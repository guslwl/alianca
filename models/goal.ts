import { z } from "zod";
import type { QueryExecutor } from "@/infra/database";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/infra/errors";
import {
  assertCan,
  filterGoalOutput,
  type AuthenticatedActor,
  type CyclePhase,
  type GoalRecord,
  type OwnerGoalDTO,
  type PublicGoalDTO,
  type VeiledGoalDTO,
} from "@/models/authorization";
import { getCurrentCycleContext } from "@/models/cycle";
import { withCurrentGroup, type Group, type MemberActor } from "@/models/group";
import { localDate, requiredText } from "@/models/validation";

export const numericAmount = z
  .number()
  .min(-9999999999.99)
  .max(9999999999.99)
  .refine(
    (value) => Number(value.toFixed(2)) === value,
    "Use no máximo duas casas decimais.",
  );

export function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

const commonGoalFields = {
  title: requiredText(3, 140),
  deadline_at: localDate.optional(),
  why_context: requiredText(1, 2000).optional(),
  why_is_public: z.boolean().default(false),
  private_notes: requiredText(1, 5000).optional(),
};

const numericGoalFields = {
  ...commonGoalFields,
  measurement_type: z.literal("numeric"),
  direction: z.enum(["increase", "decrease"]),
  baseline_value: numericAmount,
  target_value: numericAmount,
  unit: requiredText(1, 40),
};

const milestoneGoalFields = {
  ...commonGoalFields,
  measurement_type: z.literal("milestones"),
  milestones: z.array(requiredText(1, 140)).min(2).max(10),
};

function hasValidNumericDirection(
  goal:
    | {
        measurement_type: "numeric";
        direction: "increase" | "decrease";
        baseline_value: number;
        target_value: number;
      }
    | { measurement_type: "milestones" },
) {
  return (
    goal.measurement_type !== "numeric" ||
    (goal.direction === "increase"
      ? goal.target_value > goal.baseline_value
      : goal.target_value < goal.baseline_value)
  );
}

export const anchorGoalSchema = z
  .discriminatedUnion("measurement_type", [
    z.strictObject(numericGoalFields),
    z.strictObject(milestoneGoalFields),
  ])
  .refine(
    hasValidNumericDirection,
    "O alvo precisa seguir a direção escolhida.",
  );

export const createGoalSchema = z
  .discriminatedUnion("measurement_type", [
    z.strictObject({
      ...numericGoalFields,
      is_anchor: z.boolean().default(false),
    }),
    z.strictObject({
      ...milestoneGoalFields,
      is_anchor: z.boolean().default(false),
    }),
  ])
  .refine(
    hasValidNumericDirection,
    "O alvo precisa seguir a direção escolhida.",
  );

export const updateGoalSchema = z
  .strictObject({
    title: requiredText(3, 140).optional(),
    deadline_at: localDate.optional(),
    unit: requiredText(1, 40).optional(),
    why_context: z.union([requiredText(1, 2000), z.null()]).optional(),
    why_is_public: z.boolean().optional(),
    private_notes: z.union([requiredText(1, 5000), z.null()]).optional(),
    status: z.enum(["archived", "completed"]).optional(),
    is_anchor: z.literal(true).optional(),
  })
  .refine(
    (data) => Object.keys(data).length > 0,
    "Informe ao menos um campo para atualizar.",
  );

interface MilestoneOutput {
  id: string;
  title: string;
  position: number;
  completed_at: Date | null;
  completed_in_cycle_id: string | null;
}

interface GoalDbRow {
  id: string;
  group_id: string;
  group_member_id: string;
  is_anchor: boolean;
  status: "active" | "completed" | "archived";
  title: string;
  measurement_type: "numeric" | "milestones";
  direction: "increase" | "decrease" | null;
  baseline_value: string | null;
  target_value: string | null;
  current_value: string | null;
  unit: string | null;
  deadline_at: Date;
  why_context: string | null;
  why_is_public: boolean;
  private_notes: string | null;
  passes_remaining: number;
}

interface MilestoneDbRow extends MilestoneOutput {
  goal_id: string;
}

function toGoalRecord(row: GoalDbRow): GoalRecord {
  return {
    id: row.id,
    groupId: row.group_id,
    groupMemberId: row.group_member_id,
    isAnchor: row.is_anchor,
    status: row.status,
    title: row.title,
    measurementType: row.measurement_type,
    direction: row.direction,
    baselineValue: toNumber(row.baseline_value),
    targetValue: toNumber(row.target_value),
    currentValue: toNumber(row.current_value),
    unit: row.unit,
    deadlineAt: row.deadline_at,
    whyContext: row.why_context,
    whyIsPublic: row.why_is_public,
    privateNotes: row.private_notes,
    passesRemaining: row.passes_remaining,
  };
}

function isFullGoal(
  dto: OwnerGoalDTO | PublicGoalDTO | VeiledGoalDTO,
): dto is OwnerGoalDTO | PublicGoalDTO {
  return "status" in dto;
}

function serializeGoal(
  dto: OwnerGoalDTO | PublicGoalDTO | VeiledGoalDTO,
  milestones: MilestoneOutput[],
) {
  if (!isFullGoal(dto)) {
    return {
      id: dto.id,
      group_member_id: dto.groupMemberId,
      is_anchor: dto.isAnchor,
      title: dto.title,
      veiled: true as const,
    };
  }

  const base = {
    id: dto.id,
    group_member_id: dto.groupMemberId,
    is_anchor: dto.isAnchor,
    status: dto.status,
    title: dto.title,
    measurement_type: dto.measurementType,
    direction: dto.direction,
    baseline_value: dto.baselineValue,
    target_value: dto.targetValue,
    current_value: dto.currentValue,
    unit: dto.unit,
    deadline_at: dto.deadlineAt,
    why_context: dto.whyContext,
    why_is_public: dto.whyIsPublic,
    passes_remaining: dto.passesRemaining,
    milestones,
    veiled: false as const,
  };

  if ("privateNotes" in dto) {
    return {
      ...base,
      private_notes: dto.privateNotes,
    };
  }

  return base;
}

async function fetchMilestonesByGoalIds(
  client: QueryExecutor,
  goalIds: string[],
): Promise<Map<string, MilestoneOutput[]>> {
  const map = new Map<string, MilestoneOutput[]>();
  if (goalIds.length === 0) return map;

  const { rows } = await client.query<MilestoneDbRow>(
    `SELECT id, goal_id, title, position, completed_at, completed_in_cycle_id
     FROM goal_milestones
     WHERE goal_id = ANY($1::uuid[])
     ORDER BY position ASC, id ASC`,
    [goalIds],
  );

  for (const { goal_id, ...milestone } of rows) {
    const list = map.get(goal_id) ?? [];
    list.push(milestone);
    map.set(goal_id, list);
  }
  return map;
}

async function hydrateGoals(
  client: QueryExecutor,
  actor: MemberActor,
  rows: GoalDbRow[],
  cycleProjection?: { cyclePhase: CyclePhase; viewerSubmittedCheckIn: boolean },
) {
  const projected = rows.map((row) => ({
    row,
    dto: filterGoalOutput(actor, toGoalRecord(row), cycleProjection),
  }));

  const milestoneGoalIds = projected
    .filter(
      ({ row, dto }) =>
        isFullGoal(dto) && row.measurement_type === "milestones",
    )
    .map(({ row }) => row.id);

  const milestonesByGoal = await fetchMilestonesByGoalIds(
    client,
    milestoneGoalIds,
  );

  return projected.map(({ row, dto }) =>
    serializeGoal(dto, milestonesByGoal.get(row.id) ?? []),
  );
}

// SQL-level projection: private_notes never leaves Postgres for peers;
// why_context leaves only when public; peer progress fields are masked while veiled.
const goalSelectColumns = (viewerParam: string, veiledParam?: string) => {
  const unmasked = veiledParam
    ? `(g.group_member_id = ${viewerParam} OR NOT ${veiledParam}::boolean)`
    : "TRUE";
  return `
    g.id,
    m.group_id,
    g.group_member_id,
    g.is_anchor,
    g.status,
    g.title,
    g.measurement_type,
    CASE WHEN ${unmasked} THEN g.direction ELSE NULL END AS direction,
    CASE WHEN ${unmasked} THEN g.baseline_value ELSE NULL END AS baseline_value,
    CASE WHEN ${unmasked} THEN g.target_value ELSE NULL END AS target_value,
    CASE WHEN ${unmasked} THEN g.current_value ELSE NULL END AS current_value,
    CASE WHEN ${unmasked} THEN g.unit ELSE NULL END AS unit,
    g.deadline_at,
    CASE WHEN g.group_member_id = ${viewerParam} OR (g.why_is_public AND ${unmasked})
      THEN g.why_context ELSE NULL END AS why_context,
    g.why_is_public,
    CASE WHEN g.group_member_id = ${viewerParam} THEN g.private_notes ELSE NULL END AS private_notes,
    CASE WHEN ${unmasked} THEN g.passes_remaining ELSE 0 END AS passes_remaining
  `;
};

async function insertGoalRow(
  client: QueryExecutor,
  actor: MemberActor,
  group: Group,
  goal: z.infer<typeof anchorGoalSchema>,
  isAnchor: boolean,
): Promise<{ row: GoalDbRow; milestones: MilestoneOutput[] }> {
  assertCan(actor, "create:goal", { groupId: group.id });
  const numeric = goal.measurement_type === "numeric" ? goal : null;
  const {
    rows: [created],
  } = await client.query<Omit<GoalDbRow, "group_id">>(
    `WITH deadline AS (
       SELECT COALESCE(($9::date + time '09:00') AT TIME ZONE $10, $11::timestamptz) AS value
     )
     INSERT INTO goals (
       group_member_id, is_anchor, title, measurement_type, direction,
       baseline_value, target_value, current_value, unit,
       deadline_at, why_context, why_is_public, private_notes
     )
     SELECT $1, $2, $3, $4, $5, $6, $7, $6, $8, value, $12, $13, $14
     FROM deadline WHERE statement_timestamp() < value AND value <= $11
     RETURNING id, group_member_id, is_anchor, status, title, measurement_type,
               direction, baseline_value, target_value, current_value, unit,
               deadline_at, why_context, why_is_public, private_notes, passes_remaining`,
    [
      actor.membership.id,
      isAnchor,
      goal.title,
      goal.measurement_type,
      numeric?.direction,
      numeric?.baseline_value,
      numeric?.target_value,
      numeric?.unit,
      goal.deadline_at,
      group.timezone,
      group.ends_at,
      goal.why_context,
      goal.why_is_public,
      goal.private_notes,
    ],
  );
  if (!created) {
    throw new ValidationError({
      message:
        "O prazo da meta deve ser futuro e respeitar o encerramento do grupo.",
    });
  }

  let milestones: MilestoneOutput[] = [];
  if (goal.measurement_type === "milestones") {
    const inserted = await client.query<MilestoneOutput>(
      `INSERT INTO goal_milestones (goal_id, title, position)
       SELECT $1, title, ordinal - 1 FROM unnest($2::text[]) WITH ORDINALITY AS step(title, ordinal)
       RETURNING id, title, position, completed_at, completed_in_cycle_id`,
      [created.id, goal.milestones],
    );
    milestones = inserted.rows;
  }

  return { row: { ...created, group_id: group.id }, milestones };
}

export async function createAnchor(
  client: QueryExecutor,
  actor: MemberActor,
  group: Group,
  goal: z.infer<typeof anchorGoalSchema>,
): Promise<string> {
  const { row } = await insertGoalRow(client, actor, group, goal, true);
  return row.id;
}

async function resolvePeerCycleProjection(
  client: QueryExecutor,
  groupId: string,
  viewerMemberId: string,
) {
  const cycleContext = await getCurrentCycleContext(
    client,
    groupId,
    viewerMemberId,
  );
  const cyclePhase: CyclePhase = cycleContext
    ? cycleContext.phase
    : "scheduled";
  const viewerSubmittedCheckIn = cycleContext?.viewerSubmitted ?? false;
  const veiledForPeers =
    (cyclePhase === "open" || cyclePhase === "grace") &&
    !viewerSubmittedCheckIn;
  return {
    cycleProjection: { cyclePhase, viewerSubmittedCheckIn },
    veiledForPeers,
  };
}

export async function listGroupGoals(
  actor: AuthenticatedActor,
  groupId: string,
  memberId?: string,
) {
  const { goals } = await getGoalsWithGroup(actor, groupId, memberId);
  return { goals };
}

export function getGoalsWithGroup(
  actor: AuthenticatedActor,
  groupId: string,
  memberId?: string,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "read",
    async (client, current, group) => {
      assertCan(current, "read:group", { groupId });

      if (memberId) {
        const {
          rows: [member],
        } = await client.query<{ id: string }>(
          `SELECT id FROM group_members
         WHERE id = $1 AND group_id = $2 AND status = 'active'`,
          [memberId, groupId],
        );
        if (!member) {
          throw new NotFoundError({ message: "Integrante não encontrado." });
        }
      }

      const ownOnly = memberId === current.membership.id;
      const { cycleProjection, veiledForPeers } = ownOnly
        ? { cycleProjection: undefined, veiledForPeers: false }
        : await resolvePeerCycleProjection(
            client,
            groupId,
            current.membership.id,
          );

      const { rows } = await client.query<GoalDbRow>(
        `SELECT ${goalSelectColumns("$2", "$4")}
       FROM goals g
       JOIN group_members m ON m.id = g.group_member_id
       WHERE m.group_id = $1
         AND m.status = 'active'
         AND ($3::uuid IS NULL OR m.id = $3)
       ORDER BY m.joined_at ASC, m.id ASC,
                g.is_anchor DESC,
                CASE
                  WHEN g.group_member_id = $2 OR NOT $4::boolean
                    THEN CASE g.status WHEN 'active' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END
                  ELSE 0
                END,
                g.created_at ASC, g.id ASC`,
        [groupId, current.membership.id, memberId ?? null, veiledForPeers],
      );

      return {
        group,
        ended: group.ends_at.getTime() <= Date.now(),
        goals: await hydrateGoals(client, current, rows, cycleProjection),
      };
    },
  );
}

export function getGoal(
  actor: AuthenticatedActor,
  groupId: string,
  goalId: string,
) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
    assertCan(current, "read:group", { groupId });

    const { cycleProjection, veiledForPeers } =
      await resolvePeerCycleProjection(client, groupId, current.membership.id);

    const {
      rows: [row],
    } = await client.query<GoalDbRow>(
      `SELECT ${goalSelectColumns("$3", "$4")}
       FROM goals g
       JOIN group_members m ON m.id = g.group_member_id
       WHERE g.id = $1 AND m.group_id = $2 AND m.status = 'active'`,
      [goalId, groupId, current.membership.id, veiledForPeers],
    );
    if (!row) {
      throw new NotFoundError({ message: "Meta não encontrada." });
    }

    const [goal] = await hydrateGoals(client, current, [row], cycleProjection);
    return { goal };
  });
}

export function createGoal(
  actor: AuthenticatedActor,
  groupId: string,
  input: z.infer<typeof createGoalSchema>,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "member-write",
    async (client, current, group) => {
      if (current.membership.status !== "active") {
        throw new ForbiddenError();
      }
      assertCan(current, "create:goal", { groupId });
      if (group.status !== "draft" && group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está mais ativo." });
      }

      const {
        rows: [counts],
      } = await client.query<{
        active_count: number;
        has_anchor: boolean;
        group_ended: boolean;
      }>(
        `SELECT
           count(*)::int AS active_count,
           bool_or(is_anchor) IS TRUE AS has_anchor,
           (statement_timestamp() >= $2) AS group_ended
         FROM goals
         WHERE group_member_id = $1 AND status = 'active'`,
        [current.membership.id, group.ends_at],
      );

      if (counts.group_ended) {
        throw new ConflictError({ message: "O grupo não está mais ativo." });
      }
      if (counts.active_count >= 5) {
        throw new ConflictError({
          message: "Você já atingiu o limite de cinco metas ativas.",
        });
      }
      if (input.is_anchor && counts.has_anchor) {
        throw new ConflictError({
          message: "Você já possui uma meta âncora ativa.",
        });
      }

      const { is_anchor, ...goalPayload } = input;
      const { row, milestones } = await insertGoalRow(
        client,
        current,
        group,
        goalPayload,
        is_anchor,
      );
      const dto = filterGoalOutput(current, toGoalRecord(row));
      return { goal: serializeGoal(dto, milestones) };
    },
  );
}

export function updateGoal(
  actor: AuthenticatedActor,
  groupId: string,
  goalId: string,
  input: z.infer<typeof updateGoalSchema>,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "member-write",
    async (client, current, group) => {
      if (current.membership.status !== "active") {
        throw new ForbiddenError();
      }
      if (group.status !== "draft" && group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está mais ativo." });
      }

      const {
        rows: [existing],
      } = await client.query<
        GoalDbRow & { group_ended: boolean; deadline_changed: boolean }
      >(
        `SELECT ${goalSelectColumns("$3")}, (statement_timestamp() >= $4) AS group_ended,
           ($5::date IS NOT NULL AND g.deadline_at <> (($5::date + time '09:00') AT TIME ZONE $6)) AS deadline_changed
         FROM goals g
         JOIN group_members m ON m.id = g.group_member_id
         WHERE g.id = $1 AND m.group_id = $2
         FOR UPDATE OF g`,
        [
          goalId,
          groupId,
          current.membership.id,
          group.ends_at,
          input.deadline_at,
          group.timezone,
        ],
      );

      if (!existing) {
        throw new NotFoundError({ message: "Meta não encontrada." });
      }
      assertCan(current, "update:goal", {
        groupId,
        ownerMemberId: existing.group_member_id,
      });
      if (existing.group_ended) {
        throw new ConflictError({ message: "O grupo não está mais ativo." });
      }

      const mutatesActiveOnlyFields =
        input.title !== undefined ||
        input.deadline_at !== undefined ||
        input.unit !== undefined ||
        input.status !== undefined ||
        input.is_anchor !== undefined;

      if (mutatesActiveOnlyFields && existing.status !== "active") {
        throw new ConflictError({
          message: "Apenas metas ativas podem ter estes campos alterados.",
        });
      }
      if (input.unit !== undefined && existing.measurement_type !== "numeric") {
        throw new ValidationError({
          message: "A unidade só se aplica a metas numéricas.",
        });
      }
      if (input.is_anchor && input.status !== undefined) {
        throw new ValidationError({
          message:
            "Não é possível promover e encerrar a mesma meta simultaneamente.",
        });
      }

      if (input.status !== undefined) {
        const {
          rows: [inOpenCheckIn],
        } = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1
             FROM check_in_entries e
             JOIN check_ins ci ON ci.id = e.check_in_id
             JOIN check_in_cycles c ON c.id = ci.cycle_id
             WHERE e.goal_id = $1
               AND c.opens_at <= statement_timestamp()
               AND statement_timestamp() < c.grace_ends_at
           ) AS exists`,
          [existing.id],
        );
        if (inOpenCheckIn.exists) {
          throw new ConflictError({
            message:
              "Esta meta já faz parte do check-in da quinzena aberta. Edite o check-in ou aguarde o encerramento da janela.",
          });
        }
      }

      if (input.status === "archived") {
        if (existing.is_anchor) {
          throw new ConflictError({
            message: "A meta âncora não pode ser arquivada.",
          });
        }
        const {
          rows: [activeCounts],
        } = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM goals
           WHERE group_member_id = $1 AND status = 'active'`,
          [current.membership.id],
        );
        if (activeCounts.count <= 1) {
          throw new ConflictError({
            message: "Mantenha pelo menos uma meta ativa.",
          });
        }
      }

      if (input.is_anchor && !existing.is_anchor) {
        const {
          rows: [anchorCheck],
        } = await client.query<{ exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM goals
             WHERE group_member_id = $1 AND is_anchor = TRUE AND status = 'active'
           ) AS exists`,
          [current.membership.id],
        );
        if (anchorCheck.exists) {
          throw new ConflictError({
            message: "Você já possui uma meta âncora ativa.",
          });
        }
      }

      const nextTitle = input.title ?? existing.title;
      const nextUnit = input.unit ?? existing.unit;
      const nextWhyContext =
        input.why_context !== undefined
          ? input.why_context
          : existing.why_context;
      const nextWhyIsPublic = input.why_is_public ?? existing.why_is_public;
      const nextPrivateNotes =
        input.private_notes !== undefined
          ? input.private_notes
          : existing.private_notes;
      const nextStatus = input.status ?? existing.status;
      const nextIsAnchor = input.is_anchor ? true : existing.is_anchor;
      if (
        group.status === "active" &&
        nextIsAnchor &&
        (nextTitle !== existing.title ||
          nextUnit !== existing.unit ||
          existing.deadline_changed)
      ) {
        throw new ConflictError({
          message:
            "Após o início do grupo, o título, o prazo e a unidade da meta âncora não podem mudar.",
        });
      }

      const {
        rows: [updated],
      } = await client.query<GoalDbRow>(
        `WITH next_deadline AS (
           SELECT
             CASE
               WHEN $9::date IS NULL THEN $12::timestamptz
               ELSE ($9::date + time '09:00') AT TIME ZONE $10
             END AS value
         )
         UPDATE goals g
         SET
           title = $2,
           unit = $3,
           why_context = $4,
           why_is_public = $5,
           private_notes = $6,
           status = $7,
           is_anchor = $8,
           deadline_at = next_deadline.value,
           completed_at = CASE
             WHEN $7 = 'completed' AND g.completed_at IS NULL THEN statement_timestamp()
             ELSE g.completed_at
           END,
           archived_at = CASE
             WHEN $7 = 'archived' AND g.archived_at IS NULL THEN statement_timestamp()
             ELSE g.archived_at
           END
         FROM next_deadline, group_members m
         WHERE g.id = $1
           AND m.id = g.group_member_id
           AND (
             $9::date IS NULL
             OR (statement_timestamp() < next_deadline.value AND next_deadline.value <= $11)
           )
         RETURNING ${goalSelectColumns("$13")}`,
        [
          existing.id,
          nextTitle,
          nextUnit,
          nextWhyContext,
          nextWhyIsPublic,
          nextPrivateNotes,
          nextStatus,
          nextIsAnchor,
          existing.deadline_changed ? input.deadline_at : null,
          group.timezone,
          group.ends_at,
          existing.deadline_at,
          current.membership.id,
        ],
      );

      if (!updated) {
        throw new ValidationError({
          message:
            "O prazo da meta deve ser futuro e respeitar o encerramento do grupo.",
        });
      }

      // Only public, changed fields enter the log. This runs in the same
      // transaction as the goal update and never serializes the goal DTO.
      const date = (value: Date) =>
        value.toLocaleDateString("pt-BR", { timeZone: group.timezone });
      const changes = [
        ["title", existing.title, updated.title],
        ["unit", existing.unit, updated.unit],
        ["deadline", date(existing.deadline_at), date(updated.deadline_at)],
      ].filter(([, before, after]) => before !== after);
      if (input.status === "archived") changes.push(["archive", null, null]);
      if (changes.length) {
        await client.query(
          `INSERT INTO goal_events(goal_id,cycle_number,title,field,previous_value,new_value)
           SELECT $1, COALESCE(
             (SELECT min(cycle_number) FROM check_in_cycles WHERE group_id=$2 AND grace_ends_at>statement_timestamp()),
             (SELECT max(cycle_number) FROM check_in_cycles WHERE group_id=$2), 1
           ), $3, change.field, change.before_value, change.after_value
           FROM unnest($4::text[], $5::text[], $6::text[]) AS change(field,before_value,after_value)`,
          [
            updated.id,
            groupId,
            updated.title,
            ...[0, 1, 2].map((i) => changes.map((change) => change[i])),
          ],
        );
      }
      const [goal] = await hydrateGoals(client, current, [updated]);
      return { goal };
    },
  );
}

export interface GoalEvent {
  id: string;
  goal_id: string;
  member_name: string | null;
  title: string;
  field: "title" | "unit" | "deadline" | "archive";
  previous_value: string | null;
  new_value: string | null;
  created_at: Date;
}

export function listGoalEvents(
  actor: AuthenticatedActor,
  groupId: string,
  scope: "self" | "group" | number,
) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
    assertCan(current, "read:group", { groupId });
    const ownOnly =
      scope === "self" ||
      (await resolvePeerCycleProjection(client, groupId, current.membership.id))
        .veiledForPeers;
    const { rows } = await client.query<GoalEvent>(
      `SELECT e.id,e.goal_id,e.title,e.field,e.previous_value,e.new_value,e.created_at,u.name AS member_name
     FROM goal_events e JOIN goals g ON g.id=e.goal_id
     JOIN group_members m ON m.id=g.group_member_id JOIN users u ON u.id=m.user_id
     WHERE m.group_id=$1 AND (NOT $2::boolean OR m.id=$3)
       AND (($4::int IS NULL AND m.status='active') OR (e.cycle_number=$4 AND e.field='archive'))
     ORDER BY e.created_at DESC,e.field`,
      [
        groupId,
        ownOnly,
        current.membership.id,
        typeof scope === "number" ? scope : null,
      ],
    );
    return rows;
  });
}
