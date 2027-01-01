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

const common = {
  title: requiredText(3, 140),
  deadline_at: localDate.optional(),
  why_context: requiredText(1, 2000).optional(),
  why_is_public: z.boolean().default(false),
  private_notes: requiredText(1, 5000).optional(),
};

export const anchorGoalSchema = z
  .discriminatedUnion("measurement_type", [
    z.strictObject({
      ...common,
      measurement_type: z.literal("numeric"),
      direction: z.enum(["increase", "decrease"]),
      baseline_value: numericAmount,
      target_value: numericAmount,
      unit: requiredText(1, 40),
    }),
    z.strictObject({
      ...common,
      measurement_type: z.literal("milestones"),
      milestones: z.array(requiredText(1, 140)).min(2).max(10),
    }),
  ])
  .refine(
    (goal) =>
      goal.measurement_type !== "numeric" ||
      (goal.direction === "increase"
        ? goal.target_value > goal.baseline_value
        : goal.target_value < goal.baseline_value),
    "O alvo precisa seguir a direção escolhida.",
  );

export const createGoalSchema = z
  .discriminatedUnion("measurement_type", [
    z.strictObject({
      ...common,
      is_anchor: z.boolean().default(false),
      measurement_type: z.literal("numeric"),
      direction: z.enum(["increase", "decrease"]),
      baseline_value: numericAmount,
      target_value: numericAmount,
      unit: requiredText(1, 40),
    }),
    z.strictObject({
      ...common,
      is_anchor: z.boolean().default(false),
      measurement_type: z.literal("milestones"),
      milestones: z.array(requiredText(1, 140)).min(2).max(10),
    }),
  ])
  .refine(
    (goal) =>
      goal.measurement_type !== "numeric" ||
      (goal.direction === "increase"
        ? goal.target_value > goal.baseline_value
        : goal.target_value < goal.baseline_value),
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

export interface MilestoneOutput {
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
  completed_at: Date | null;
  archived_at: Date | null;
}

interface MilestoneDbRow extends MilestoneOutput {
  goal_id: string;
}

function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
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

  for (const row of rows) {
    const list = map.get(row.goal_id) ?? [];
    list.push({
      id: row.id,
      title: row.title,
      position: row.position,
      completed_at: row.completed_at,
      completed_in_cycle_id: row.completed_in_cycle_id,
    });
    map.set(row.goal_id, list);
  }
  return map;
}

const goalSelectColumns = (viewerParam: string) => `
  g.id,
  m.group_id,
  g.group_member_id,
  g.is_anchor,
  g.status,
  g.title,
  g.measurement_type,
  g.direction,
  g.baseline_value,
  g.target_value,
  g.current_value,
  g.unit,
  g.deadline_at,
  CASE WHEN g.group_member_id = ${viewerParam} OR g.why_is_public THEN g.why_context ELSE NULL END AS why_context,
  g.why_is_public,
  CASE WHEN g.group_member_id = ${viewerParam} THEN g.private_notes ELSE NULL END AS private_notes,
  g.passes_remaining,
  g.completed_at,
  g.archived_at
`;

async function insertGoalRow(
  client: QueryExecutor,
  actor: MemberActor,
  group: Group,
  goal: z.infer<typeof anchorGoalSchema>,
  isAnchor: boolean,
): Promise<string> {
  assertCan(actor, "create:goal", { groupId: group.id });
  const numeric = goal.measurement_type === "numeric" ? goal : null;
  const {
    rows: [created],
  } = await client.query<{ id: string }>(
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
     RETURNING id`,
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
  if (!created)
    throw new ValidationError({
      message:
        "O prazo da meta deve ser futuro e respeitar o encerramento do grupo.",
    });
  if (goal.measurement_type === "milestones") {
    await client.query(
      `INSERT INTO goal_milestones (goal_id, title, position)
       SELECT $1, title, ordinal - 1 FROM unnest($2::text[]) WITH ORDINALITY AS step(title, ordinal)`,
      [created.id, goal.milestones],
    );
  }
  return created.id;
}

export function createAnchor(
  client: QueryExecutor,
  actor: MemberActor,
  group: Group,
  goal: z.infer<typeof anchorGoalSchema>,
) {
  return insertGoalRow(client, actor, group, goal, true);
}

export function listGroupGoals(
  actor: AuthenticatedActor,
  groupId: string,
  memberId?: string,
) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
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

    const cycleContext = await getCurrentCycleContext(
      client,
      groupId,
      current.membership.id,
    );
    const cycleProjection = {
      cyclePhase: cycleContext ? cycleContext.phase : ("scheduled" as const),
      viewerSubmittedCheckIn: cycleContext?.viewerSubmitted ?? false,
    };

    const { rows } = await client.query<GoalDbRow>(
      `SELECT ${goalSelectColumns("$2")}
       FROM goals g
       JOIN group_members m ON m.id = g.group_member_id
       WHERE m.group_id = $1
         AND m.status = 'active'
         AND ($3::uuid IS NULL OR m.id = $3)
       ORDER BY m.joined_at ASC, m.id ASC,
                g.is_anchor DESC,
                CASE g.status WHEN 'active' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END,
                g.created_at ASC, g.id ASC`,
      [groupId, current.membership.id, memberId ?? null],
    );

    const projected = rows.map((row) => ({
      row,
      dto: filterGoalOutput(current, toGoalRecord(row), cycleProjection),
    }));

    const unlockedMilestoneGoalIds = projected
      .filter(
        ({ row, dto }) =>
          isFullGoal(dto) && row.measurement_type === "milestones",
      )
      .map(({ row }) => row.id);

    const milestonesByGoal = await fetchMilestonesByGoalIds(
      client,
      unlockedMilestoneGoalIds,
    );

    return {
      goals: projected.map(({ row, dto }) =>
        serializeGoal(dto, milestonesByGoal.get(row.id) ?? []),
      ),
    };
  });
}

export function getGoal(
  actor: AuthenticatedActor,
  groupId: string,
  goalId: string,
) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
    assertCan(current, "read:group", { groupId });

    const {
      rows: [row],
    } = await client.query<GoalDbRow>(
      `SELECT ${goalSelectColumns("$3")}
       FROM goals g
       JOIN group_members m ON m.id = g.group_member_id
       WHERE g.id = $1 AND m.group_id = $2 AND m.status = 'active'`,
      [goalId, groupId, current.membership.id],
    );
    if (!row) {
      throw new NotFoundError({ message: "Meta não encontrada." });
    }

    const cycleContext = await getCurrentCycleContext(
      client,
      groupId,
      current.membership.id,
    );
    const cycleProjection = {
      cyclePhase: cycleContext ? cycleContext.phase : ("scheduled" as const),
      viewerSubmittedCheckIn: cycleContext?.viewerSubmitted ?? false,
    };

    const dto = filterGoalOutput(current, toGoalRecord(row), cycleProjection);
    const milestonesByGoal =
      isFullGoal(dto) && row.measurement_type === "milestones"
        ? await fetchMilestonesByGoalIds(client, [row.id])
        : new Map<string, MilestoneOutput[]>();

    return {
      goal: serializeGoal(dto, milestonesByGoal.get(row.id) ?? []),
    };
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
    "write",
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
      } = await client.query<{ active_count: number; has_anchor: boolean }>(
        `SELECT
           count(*)::int AS active_count,
           bool_or(is_anchor) IS TRUE AS has_anchor
         FROM goals
         WHERE group_member_id = $1 AND status = 'active'`,
        [current.membership.id],
      );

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
      const goalId = await insertGoalRow(
        client,
        current,
        group,
        goalPayload,
        is_anchor,
      );

      const {
        rows: [row],
      } = await client.query<GoalDbRow>(
        `SELECT ${goalSelectColumns("$2")}
         FROM goals g
         JOIN group_members m ON m.id = g.group_member_id
         WHERE g.id = $1`,
        [goalId, current.membership.id],
      );

      const milestonesByGoal =
        row.measurement_type === "milestones"
          ? await fetchMilestonesByGoalIds(client, [row.id])
          : new Map<string, MilestoneOutput[]>();
      const dto = filterGoalOutput(current, toGoalRecord(row));

      return {
        goal: serializeGoal(dto, milestonesByGoal.get(row.id) ?? []),
      };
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
    "write",
    async (client, current, group) => {
      if (current.membership.status !== "active") {
        throw new ForbiddenError();
      }
      if (group.status !== "draft" && group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está mais ativo." });
      }

      const {
        rows: [existing],
      } = await client.query<GoalDbRow>(
        `SELECT ${goalSelectColumns("$3")}
         FROM goals g
         JOIN group_members m ON m.id = g.group_member_id
         WHERE g.id = $1 AND m.group_id = $2
         FOR UPDATE OF g`,
        [goalId, groupId, current.membership.id],
      );

      if (!existing) {
        throw new NotFoundError({ message: "Meta não encontrada." });
      }

      assertCan(current, "update:goal", {
        groupId,
        ownerMemberId: existing.group_member_id,
      });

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
          input.deadline_at ?? null,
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

      const milestonesByGoal =
        updated.measurement_type === "milestones"
          ? await fetchMilestonesByGoalIds(client, [updated.id])
          : new Map<string, MilestoneOutput[]>();
      const dto = filterGoalOutput(current, toGoalRecord(updated));

      return {
        goal: serializeGoal(dto, milestonesByGoal.get(updated.id) ?? []),
      };
    },
  );
}
