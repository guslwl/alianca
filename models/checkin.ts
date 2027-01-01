import { z } from "zod";
import type { QueryExecutor } from "@/infra/database";
import { sendHelpRequestEmail } from "@/infra/email";
import { getAuthEnv } from "@/infra/env";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/infra/errors";
import {
  assertCan,
  can,
  type AuthenticatedActor,
  type CheckInEntryStatus,
} from "@/models/authorization";
import { getCycleForGroup } from "@/models/cycle";
import { numericAmount } from "@/models/goal";
import { withCurrentGroup } from "@/models/group";
import { requiredText } from "@/models/validation";

const milestoneIds = z
  .array(z.uuid())
  .max(10)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    "Não repita marcos na mesma entrada.",
  );

const checkInEntrySchema = z.discriminatedUnion("status", [
  z.strictObject({
    goal_id: z.uuid(),
    status: z.literal("on_track"),
    reported_value: numericAmount.optional(),
    completed_milestone_ids: milestoneIds.optional(),
    past_14_days: requiredText(15, 2000),
    next_14_days: requiredText(15, 2000),
    requested_help: z.literal(false).optional().default(false),
  }),
  z.strictObject({
    goal_id: z.uuid(),
    status: z.literal("stuck"),
    reported_value: numericAmount.optional(),
    completed_milestone_ids: milestoneIds.optional(),
    past_14_days: requiredText(15, 2000),
    next_14_days: z.union([requiredText(15, 2000), z.null()]).optional(),
    requested_help: z.boolean().default(false),
  }),
  z.strictObject({
    goal_id: z.uuid(),
    status: z.literal("breather"),
    requested_help: z.literal(false).optional().default(false),
  }),
  z.strictObject({
    goal_id: z.uuid(),
    status: z.literal("completed"),
    reported_value: numericAmount.optional(),
    completed_milestone_ids: milestoneIds.optional(),
    past_14_days: requiredText(15, 2000),
    requested_help: z.literal(false).optional().default(false),
  }),
]);

export const submitCheckInSchema = z
  .strictObject({
    entries: z.array(checkInEntrySchema).min(1).max(10),
  })
  .refine(
    (payload) =>
      new Set(payload.entries.map((entry) => entry.goal_id)).size ===
      payload.entries.length,
    "Não repita a mesma meta no check-in.",
  );

export const reactionKindSchema = z.enum(["apoio", "forca", "olho"]);

export const createReactionSchema = z.strictObject({
  kind: reactionKindSchema,
});

export const createCommentSchema = z.strictObject({
  body: requiredText(1, 600),
  check_in_entry_id: z.uuid().optional(),
});

type CheckInEntryInput = z.infer<typeof checkInEntrySchema>;
export type ReactionKind = z.infer<typeof reactionKindSchema>;

interface GoalStateRow {
  id: string;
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
  passes_remaining: number;
}

interface MilestoneRow {
  id: string;
  goal_id: string;
  title: string;
  position: number;
  completed_at: Date | null;
  completed_in_cycle_id: string | null;
}

interface CheckInRow {
  id: string;
  cycle_id: string;
  group_member_id: string;
  submitted_at: Date;
  submitted_in_grace: boolean;
  edited_at: Date | null;
}

interface CheckInEntryRow {
  id: string;
  check_in_id: string;
  goal_id: string;
  status: CheckInEntryStatus;
  reported_value: string | null;
  past_14_days: string | null;
  next_14_days: string | null;
  requested_help: boolean;
}

interface HelpDispatchJob {
  cycleId: string;
  memberId: string;
  requesterName: string;
  groupName: string;
  entryIds: string[];
  recipientEmails: string[];
}

function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function validateEntryForGoal(entry: CheckInEntryInput, goal: GoalStateRow) {
  if (entry.status === "breather") {
    return;
  }

  if (goal.measurement_type === "numeric") {
    if (entry.completed_milestone_ids !== undefined) {
      throw new ValidationError({
        message: "Marcos só podem ser enviados em metas por etapas.",
      });
    }
    if (
      (entry.status === "on_track" || entry.status === "completed") &&
      entry.reported_value === undefined
    ) {
      throw new ValidationError({
        message: `Informe o valor atual para a meta "${goal.title}".`,
      });
    }
  } else {
    if (entry.reported_value !== undefined) {
      throw new ValidationError({
        message: "Valor numérico só se aplica a metas numéricas.",
      });
    }
  }
}

async function applyMilestonesForCycle(
  client: QueryExecutor,
  goalId: string,
  cycleId: string,
  desiredIds: string[],
  isEdit: boolean,
) {
  const { rows: allMilestones } = await client.query<{
    id: string;
    completed_at: Date | null;
    completed_in_cycle_id: string | null;
  }>(
    `SELECT id, completed_at, completed_in_cycle_id
     FROM goal_milestones
     WHERE goal_id = $1
     FOR UPDATE`,
    [goalId],
  );

  const byId = new Map(allMilestones.map((m) => [m.id, m]));
  for (const id of desiredIds) {
    const milestone = byId.get(id);
    if (!milestone) {
      throw new ValidationError({
        message: "Marco informado não pertence a esta meta.",
      });
    }
    if (
      milestone.completed_at !== null &&
      milestone.completed_in_cycle_id !== cycleId
    ) {
      throw new ConflictError({
        message: "Um marco concluído em ciclo anterior não pode ser reenviado.",
      });
    }
  }

  const desiredSet = new Set(desiredIds);
  if (isEdit) {
    const toUncheck = allMilestones
      .filter(
        (m) => m.completed_in_cycle_id === cycleId && !desiredSet.has(m.id),
      )
      .map((m) => m.id);
    if (toUncheck.length > 0) {
      await client.query(
        `UPDATE goal_milestones
         SET completed_at = NULL, completed_in_cycle_id = NULL
         WHERE id = ANY($1::uuid[])`,
        [toUncheck],
      );
    }
  }

  const toCheck = desiredIds.filter(
    (id) => byId.get(id)?.completed_at === null,
  );
  if (toCheck.length > 0) {
    await client.query(
      `UPDATE goal_milestones
       SET completed_at = statement_timestamp(), completed_in_cycle_id = $2
       WHERE id = ANY($1::uuid[])`,
      [toCheck, cycleId],
    );
  }
}

async function recomputeNumericCurrentValue(
  client: QueryExecutor,
  goalId: string,
) {
  await client.query(
    `UPDATE goals g
     SET current_value = COALESCE(
       (
         SELECT e.reported_value
         FROM check_in_entries e
         JOIN check_ins ci ON ci.id = e.check_in_id
         JOIN check_in_cycles c ON c.id = ci.cycle_id
         WHERE e.goal_id = g.id AND e.reported_value IS NOT NULL
         ORDER BY c.cycle_number DESC
         LIMIT 1
       ),
       g.baseline_value
     )
     WHERE g.id = $1 AND g.measurement_type = 'numeric'`,
    [goalId],
  );
}

async function fetchSerializedOwnCheckIn(
  client: QueryExecutor,
  checkInId: string,
  cycleId: string,
) {
  const {
    rows: [checkIn],
  } = await client.query<CheckInRow>(
    `SELECT id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at
     FROM check_ins
     WHERE id = $1`,
    [checkInId],
  );

  const { rows: entries } = await client.query<
    CheckInEntryRow & { goal_title: string; is_anchor: boolean }
  >(
    `SELECT
       e.id, e.check_in_id, e.goal_id, g.title AS goal_title, g.is_anchor,
       e.status, e.reported_value, e.past_14_days, e.next_14_days, e.requested_help
     FROM check_in_entries e
     JOIN goals g ON g.id = e.goal_id
     WHERE e.check_in_id = $1
     ORDER BY g.is_anchor DESC, g.created_at ASC, e.id ASC`,
    [checkInId],
  );

  const { rows: completedMilestones } = await client.query<{
    id: string;
    goal_id: string;
    title: string;
  }>(
    `SELECT id, goal_id, title
     FROM goal_milestones
     WHERE completed_in_cycle_id = $1 AND goal_id = ANY($2::uuid[])
     ORDER BY position ASC, id ASC`,
    [cycleId, entries.map((e) => e.goal_id)],
  );

  const milestonesByGoal = new Map<
    string,
    Array<{ id: string; title: string }>
  >();
  for (const m of completedMilestones) {
    const list = milestonesByGoal.get(m.goal_id) ?? [];
    list.push({ id: m.id, title: m.title });
    milestonesByGoal.set(m.goal_id, list);
  }

  return {
    id: checkIn.id,
    cycle_id: checkIn.cycle_id,
    group_member_id: checkIn.group_member_id,
    submitted_at: checkIn.submitted_at,
    submitted_in_grace: checkIn.submitted_in_grace,
    edited_at: checkIn.edited_at,
    entries: entries.map((entry) => ({
      id: entry.id,
      goal_id: entry.goal_id,
      goal_title: entry.goal_title,
      is_anchor: entry.is_anchor,
      status: entry.status,
      reported_value: toNumber(entry.reported_value),
      past_14_days: entry.past_14_days,
      next_14_days: entry.next_14_days,
      requested_help: entry.requested_help,
      completed_milestones: milestonesByGoal.get(entry.goal_id) ?? [],
    })),
  };
}

async function dispatchHelpEmails(job: HelpDispatchJob | null) {
  if (!job || job.recipientEmails.length === 0 || job.entryIds.length === 0) {
    return;
  }

  const { origin } = getAuthEnv();
  const muralUrl = `${origin}/mural`;
  const keySuffix = job.entryIds.sort().join(",");

  await Promise.allSettled(
    job.recipientEmails.map((to) =>
      sendHelpRequestEmail({
        to,
        requesterName: job.requesterName,
        groupName: job.groupName,
        muralUrl,
        idempotencyKey: `help:${job.cycleId}:${job.memberId}:${keySuffix}:${to}`,
      }),
    ),
  );
}

async function collectPeerEmails(
  client: QueryExecutor,
  groupId: string,
  excludeMemberId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ email: string }>(
    `SELECT u.email
     FROM group_members m
     JOIN users u ON u.id = m.user_id
     WHERE m.group_id = $1 AND m.status = 'active' AND m.id <> $2
     ORDER BY m.joined_at ASC, m.id ASC`,
    [groupId, excludeMemberId],
  );
  return rows.map((row) => row.email);
}

export function getCheckInForm(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
    assertCan(current, "read:mural", { groupId });
    const { cycle, phase } = await getCycleForGroup(client, groupId, cycleId);

    const {
      rows: [existing],
    } = await client.query<{ id: string }>(
      `SELECT id FROM check_ins
       WHERE cycle_id = $1 AND group_member_id = $2`,
      [cycle.id, current.membership.id],
    );

    const { rows: goals } = await client.query<GoalStateRow>(
      `SELECT
         g.id, g.is_anchor, g.status, g.title, g.measurement_type,
         g.direction, g.baseline_value, g.target_value, g.current_value,
         g.unit, g.deadline_at, g.passes_remaining
       FROM goals g
       WHERE g.group_member_id = $1
         AND (
           g.status = 'active'
           OR ($2::uuid IS NOT NULL AND EXISTS (
             SELECT 1 FROM check_in_entries e
             WHERE e.check_in_id = $2 AND e.goal_id = g.id
           ))
         )
       ORDER BY g.is_anchor DESC, g.created_at ASC, g.id ASC`,
      [current.membership.id, existing?.id ?? null],
    );

    const goalIds = goals.map((g) => g.id);
    const milestonesByGoal = new Map<string, MilestoneRow[]>();
    const previousCommitmentByGoal = new Map<
      string,
      { text: string; cycle_number: number; submitted_at: Date }
    >();

    if (goalIds.length > 0) {
      const { rows: milestones } = await client.query<MilestoneRow>(
        `SELECT id, goal_id, title, position, completed_at, completed_in_cycle_id
         FROM goal_milestones
         WHERE goal_id = ANY($1::uuid[])
         ORDER BY position ASC, id ASC`,
        [goalIds],
      );
      for (const m of milestones) {
        const list = milestonesByGoal.get(m.goal_id) ?? [];
        list.push(m);
        milestonesByGoal.set(m.goal_id, list);
      }

      const { rows: commitments } = await client.query<{
        goal_id: string;
        next_14_days: string;
        cycle_number: number;
        submitted_at: Date;
      }>(
        `SELECT DISTINCT ON (e.goal_id)
           e.goal_id, e.next_14_days, c.cycle_number, ci.submitted_at
         FROM check_in_entries e
         JOIN check_ins ci ON ci.id = e.check_in_id
         JOIN check_in_cycles c ON c.id = ci.cycle_id
         WHERE e.goal_id = ANY($1::uuid[])
           AND c.cycle_number < $2
           AND e.next_14_days IS NOT NULL
           AND char_length(trim(e.next_14_days)) > 0
         ORDER BY e.goal_id, c.cycle_number DESC`,
        [goalIds, cycle.cycle_number],
      );
      for (const c of commitments) {
        previousCommitmentByGoal.set(c.goal_id, {
          text: c.next_14_days,
          cycle_number: c.cycle_number,
          submitted_at: c.submitted_at,
        });
      }
    }

    const {
      rows: [capsuleMeta],
    } = await client.query<{ has_hope_note: boolean }>(
      `SELECT (hope_note IS NOT NULL) AS has_hope_note
       FROM group_members WHERE id = $1`,
      [current.membership.id],
    );

    const eligible =
      current.membership.firstEligibleCycleNumber !== null &&
      cycle.cycle_number >= current.membership.firstEligibleCycleNumber;
    const canSubmit =
      !existing &&
      can(current, "create:checkin", {
        groupId,
        cycleNumber: cycle.cycle_number,
        cyclePhase: phase,
      });
    const canEdit =
      Boolean(existing) &&
      can(current, "edit:checkin", {
        groupId,
        cycleNumber: cycle.cycle_number,
        cyclePhase: phase,
        ownerMemberId: current.membership.id,
      });

    const checkIn = existing
      ? await fetchSerializedOwnCheckIn(client, existing.id, cycle.id)
      : null;

    return {
      cycle: { ...cycle, phase },
      eligible,
      can_submit: canSubmit,
      can_edit: canEdit,
      has_hope_note: capsuleMeta.has_hope_note,
      goals: goals.map((goal) => ({
        id: goal.id,
        is_anchor: goal.is_anchor,
        status: goal.status,
        title: goal.title,
        measurement_type: goal.measurement_type,
        direction: goal.direction,
        baseline_value: toNumber(goal.baseline_value),
        target_value: toNumber(goal.target_value),
        current_value: toNumber(goal.current_value),
        unit: goal.unit,
        deadline_at: goal.deadline_at,
        passes_remaining: goal.passes_remaining,
        milestones: (milestonesByGoal.get(goal.id) ?? []).map((m) => ({
          id: m.id,
          title: m.title,
          position: m.position,
          completed_at: m.completed_at,
          completed_in_cycle_id: m.completed_in_cycle_id,
        })),
        previous_commitment: previousCommitmentByGoal.get(goal.id) ?? null,
      })),
      check_in: checkIn,
    };
  });
}

export async function submitCheckIn(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
  input: z.infer<typeof submitCheckInSchema>,
) {
  let helpJob: HelpDispatchJob | null = null;

  const result = await withCurrentGroup(
    actor,
    groupId,
    "write",
    async (client, current, group) => {
      if (group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está ativo." });
      }
      const { cycle, phase } = await getCycleForGroup(client, groupId, cycleId);
      assertCan(current, "create:checkin", {
        groupId,
        cycleNumber: cycle.cycle_number,
        cyclePhase: phase,
      });

      const {
        rows: [existingCheckIn],
      } = await client.query<{ id: string }>(
        `SELECT id FROM check_ins
         WHERE cycle_id = $1 AND group_member_id = $2`,
        [cycle.id, current.membership.id],
      );
      if (existingCheckIn) {
        throw new ConflictError({
          message: "Você já enviou o check-in desta quinzena.",
        });
      }

      const { rows: activeGoals } = await client.query<GoalStateRow>(
        `SELECT
           id, is_anchor, status, title, measurement_type, direction,
           baseline_value, target_value, current_value, unit,
           deadline_at, passes_remaining
         FROM goals
         WHERE group_member_id = $1 AND status = 'active'
         FOR UPDATE`,
        [current.membership.id],
      );
      if (activeGoals.length === 0) {
        throw new ConflictError({
          message: "Crie ou promova uma meta ativa antes de enviar o check-in.",
        });
      }

      const goalsById = new Map(activeGoals.map((g) => [g.id, g]));
      if (
        input.entries.length !== activeGoals.length ||
        input.entries.some((entry) => !goalsById.has(entry.goal_id))
      ) {
        throw new ValidationError({
          message: "Envie uma entrada para cada meta ativa.",
        });
      }

      const {
        rows: [checkIn],
      } = await client.query<CheckInRow>(
        `INSERT INTO check_ins (cycle_id, group_member_id, submitted_in_grace)
         VALUES ($1, $2, $3)
         RETURNING id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at`,
        [cycle.id, current.membership.id, phase === "grace"],
      );

      const newHelpEntryIds: string[] = [];

      for (const entry of input.entries) {
        const goal = goalsById.get(entry.goal_id)!;
        validateEntryForGoal(entry, goal);

        if (entry.status === "breather") {
          if (goal.passes_remaining <= 0) {
            throw new ConflictError({
              message: `Você já usou todos os passes de respiro da meta "${goal.title}".`,
            });
          }
          await client.query(
            `UPDATE goals SET passes_remaining = passes_remaining - 1 WHERE id = $1`,
            [goal.id],
          );
        }

        const reportedValue =
          entry.status === "breather" ? null : (entry.reported_value ?? null);
        const past14 = entry.status === "breather" ? null : entry.past_14_days;
        const next14 =
          entry.status === "on_track"
            ? entry.next_14_days
            : entry.status === "stuck"
              ? (entry.next_14_days ?? null)
              : null;
        const requestedHelp =
          entry.status === "stuck" ? entry.requested_help : false;

        const {
          rows: [insertedEntry],
        } = await client.query<{ id: string }>(
          `INSERT INTO check_in_entries (
             check_in_id, goal_id, status, reported_value,
             past_14_days, next_14_days, requested_help
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            checkIn.id,
            goal.id,
            entry.status,
            reportedValue,
            past14,
            next14,
            requestedHelp,
          ],
        );

        if (requestedHelp) {
          newHelpEntryIds.push(insertedEntry.id);
        }

        if (goal.measurement_type === "numeric" && reportedValue !== null) {
          await client.query(
            `UPDATE goals SET current_value = $2 WHERE id = $1`,
            [goal.id, reportedValue],
          );
        }

        if (
          goal.measurement_type === "milestones" &&
          entry.status !== "breather" &&
          entry.completed_milestone_ids &&
          entry.completed_milestone_ids.length > 0
        ) {
          await applyMilestonesForCycle(
            client,
            goal.id,
            cycle.id,
            entry.completed_milestone_ids,
            false,
          );
        }

        if (entry.status === "completed") {
          await client.query(
            `UPDATE goals SET status = 'completed', completed_at = statement_timestamp()
             WHERE id = $1`,
            [goal.id],
          );
        }
      }

      if (newHelpEntryIds.length > 0) {
        const recipientEmails = await collectPeerEmails(
          client,
          groupId,
          current.membership.id,
        );
        helpJob = {
          cycleId: cycle.id,
          memberId: current.membership.id,
          requesterName: current.user.name ?? "Alguém do grupo",
          groupName: group.name,
          entryIds: newHelpEntryIds,
          recipientEmails,
        };
      }

      return {
        check_in: await fetchSerializedOwnCheckIn(client, checkIn.id, cycle.id),
      };
    },
  );

  await dispatchHelpEmails(helpJob);
  return result;
}

export async function editCheckIn(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
  input: z.infer<typeof submitCheckInSchema>,
) {
  let helpJob: HelpDispatchJob | null = null;

  const result = await withCurrentGroup(
    actor,
    groupId,
    "write",
    async (client, current, group) => {
      if (group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está ativo." });
      }
      const { cycle, phase } = await getCycleForGroup(client, groupId, cycleId);

      const {
        rows: [existingCheckIn],
      } = await client.query<CheckInRow>(
        `SELECT id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at
         FROM check_ins
         WHERE cycle_id = $1 AND group_member_id = $2
         FOR UPDATE`,
        [cycle.id, current.membership.id],
      );
      if (!existingCheckIn) {
        throw new NotFoundError({
          message: "Envie seu check-in antes de editar.",
        });
      }

      assertCan(current, "edit:checkin", {
        groupId,
        cycleNumber: cycle.cycle_number,
        cyclePhase: phase,
        ownerMemberId: existingCheckIn.group_member_id,
      });

      const { rows: prevEntries } = await client.query<CheckInEntryRow>(
        `SELECT id, check_in_id, goal_id, status, reported_value,
                past_14_days, next_14_days, requested_help
         FROM check_in_entries
         WHERE check_in_id = $1
         FOR UPDATE`,
        [existingCheckIn.id],
      );
      const prevByGoal = new Map(prevEntries.map((e) => [e.goal_id, e]));

      const { rows: eligibleGoals } = await client.query<GoalStateRow>(
        `SELECT
           id, is_anchor, status, title, measurement_type, direction,
           baseline_value, target_value, current_value, unit,
           deadline_at, passes_remaining
         FROM goals
         WHERE group_member_id = $1
           AND (
             status = 'active'
             OR (status = 'completed' AND id = ANY($2::uuid[]))
           )
         FOR UPDATE`,
        [current.membership.id, prevEntries.map((e) => e.goal_id)],
      );

      const goalsById = new Map(eligibleGoals.map((g) => [g.id, g]));
      if (
        input.entries.length !== eligibleGoals.length ||
        input.entries.some((entry) => !goalsById.has(entry.goal_id))
      ) {
        throw new ValidationError({
          message:
            "Envie uma entrada para cada meta ativa ou já incluída neste check-in.",
        });
      }

      const newHelpEntryIds: string[] = [];

      for (const entry of input.entries) {
        const goal = goalsById.get(entry.goal_id)!;
        const prev = prevByGoal.get(entry.goal_id);
        validateEntryForGoal(entry, goal);

        const prevStatus = prev?.status;
        if (prevStatus === "breather" && entry.status !== "breather") {
          await client.query(
            `UPDATE goals SET passes_remaining = passes_remaining + 1 WHERE id = $1`,
            [goal.id],
          );
        } else if (prevStatus !== "breather" && entry.status === "breather") {
          if (goal.passes_remaining <= 0) {
            throw new ConflictError({
              message: `Você já usou todos os passes de respiro da meta "${goal.title}".`,
            });
          }
          await client.query(
            `UPDATE goals SET passes_remaining = passes_remaining - 1 WHERE id = $1`,
            [goal.id],
          );
        }

        if (prevStatus === "completed" && entry.status !== "completed") {
          if (goal.is_anchor) {
            const {
              rows: [otherAnchor],
            } = await client.query<{ exists: boolean }>(
              `SELECT EXISTS (
                 SELECT 1 FROM goals
                 WHERE group_member_id = $1 AND is_anchor = TRUE
                   AND status = 'active' AND id <> $2
               ) AS exists`,
              [current.membership.id, goal.id],
            );
            if (otherAnchor.exists) {
              throw new ConflictError({
                message:
                  "Não é possível reabrir esta meta âncora porque outra meta âncora já está ativa.",
              });
            }
          }
          await client.query(
            `UPDATE goals SET status = 'active', completed_at = NULL WHERE id = $1`,
            [goal.id],
          );
        } else if (prevStatus !== "completed" && entry.status === "completed") {
          await client.query(
            `UPDATE goals SET status = 'completed', completed_at = statement_timestamp()
             WHERE id = $1`,
            [goal.id],
          );
        }

        const reportedValue =
          entry.status === "breather" ? null : (entry.reported_value ?? null);
        const past14 = entry.status === "breather" ? null : entry.past_14_days;
        const next14 =
          entry.status === "on_track"
            ? entry.next_14_days
            : entry.status === "stuck"
              ? (entry.next_14_days ?? null)
              : null;
        const requestedHelp =
          entry.status === "stuck" ? entry.requested_help : false;

        let entryId: string;
        if (prev) {
          await client.query(
            `UPDATE check_in_entries
             SET status = $2, reported_value = $3, past_14_days = $4,
                 next_14_days = $5, requested_help = $6
             WHERE id = $1`,
            [
              prev.id,
              entry.status,
              reportedValue,
              past14,
              next14,
              requestedHelp,
            ],
          );
          entryId = prev.id;
        } else {
          const {
            rows: [inserted],
          } = await client.query<{ id: string }>(
            `INSERT INTO check_in_entries (
               check_in_id, goal_id, status, reported_value,
               past_14_days, next_14_days, requested_help
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [
              existingCheckIn.id,
              goal.id,
              entry.status,
              reportedValue,
              past14,
              next14,
              requestedHelp,
            ],
          );
          entryId = inserted.id;
        }

        if (requestedHelp && !prev?.requested_help) {
          newHelpEntryIds.push(entryId);
        }

        if (goal.measurement_type === "numeric") {
          await recomputeNumericCurrentValue(client, goal.id);
        }

        if (goal.measurement_type === "milestones") {
          const desired =
            entry.status === "breather"
              ? []
              : (entry.completed_milestone_ids ?? []);
          await applyMilestonesForCycle(
            client,
            goal.id,
            cycle.id,
            desired,
            true,
          );
        }
      }

      await client.query(
        `UPDATE check_ins SET edited_at = statement_timestamp() WHERE id = $1`,
        [existingCheckIn.id],
      );

      if (newHelpEntryIds.length > 0) {
        const recipientEmails = await collectPeerEmails(
          client,
          groupId,
          current.membership.id,
        );
        helpJob = {
          cycleId: cycle.id,
          memberId: current.membership.id,
          requesterName: current.user.name ?? "Alguém do grupo",
          groupName: group.name,
          entryIds: newHelpEntryIds,
          recipientEmails,
        };
      }

      return {
        check_in: await fetchSerializedOwnCheckIn(
          client,
          existingCheckIn.id,
          cycle.id,
        ),
      };
    },
  );

  await dispatchHelpEmails(helpJob);
  return result;
}

export function getCycleMural(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
    assertCan(current, "read:mural", { groupId });
    const { cycle, phase } = await getCycleForGroup(client, groupId, cycleId);

    const {
      rows: [viewerCheckIn],
    } = await client.query<{ id: string }>(
      `SELECT id FROM check_ins
       WHERE cycle_id = $1 AND group_member_id = $2`,
      [cycle.id, current.membership.id],
    );

    const viewerSubmitted = Boolean(viewerCheckIn);
    const muralUnlocked = phase === "closed" || viewerSubmitted;

    const { rows: presenceRows } = await client.query<{
      member_id: string;
      name: string | null;
      check_in_id: string | null;
      submitted_at: Date | null;
      submitted_in_grace: boolean | null;
      edited_at: Date | null;
    }>(
      `SELECT
         m.id AS member_id,
         u.name,
         ci.id AS check_in_id,
         ci.submitted_at,
         ci.submitted_in_grace,
         ci.edited_at
       FROM group_members m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN check_ins ci
         ON ci.group_member_id = m.id AND ci.cycle_id = $2
       WHERE m.group_id = $1
         AND m.status = 'active'
         AND m.first_eligible_cycle_number IS NOT NULL
         AND m.first_eligible_cycle_number <= $3
       ORDER BY m.joined_at ASC, m.id ASC`,
      [groupId, cycle.id, cycle.cycle_number],
    );

    const { rows: checkInRows } = await client.query<{
      id: string;
      group_member_id: string;
      member_name: string | null;
      submitted_at: Date;
      submitted_in_grace: boolean;
      edited_at: Date | null;
    }>(
      `SELECT
         ci.id,
         ci.group_member_id,
         u.name AS member_name,
         ci.submitted_at,
         ci.submitted_in_grace,
         ci.edited_at
       FROM check_ins ci
       JOIN group_members m ON m.id = ci.group_member_id
       JOIN users u ON u.id = m.user_id
       WHERE ci.cycle_id = $1
       ORDER BY ci.submitted_at DESC, ci.id ASC`,
      [cycle.id],
    );

    // SQL-level BeReal enforcement: non-help peer entries never leave Postgres while veiled.
    const { rows: visibleEntryRows } = await client.query<{
      id: string;
      check_in_id: string;
      owner_member_id: string;
      goal_id: string;
      goal_title: string;
      is_anchor: boolean;
      measurement_type: "numeric" | "milestones";
      unit: string | null;
      baseline_value: string | null;
      target_value: string | null;
      direction: "increase" | "decrease" | null;
      status: CheckInEntryStatus;
      reported_value: string | null;
      past_14_days: string | null;
      next_14_days: string | null;
      requested_help: boolean;
    }>(
      `SELECT
         e.id,
         e.check_in_id,
         ci.group_member_id AS owner_member_id,
         e.goal_id,
         g.title AS goal_title,
         g.is_anchor,
         g.measurement_type,
         g.unit,
         g.baseline_value,
         g.target_value,
         g.direction,
         e.status,
         e.reported_value,
         e.past_14_days,
         e.next_14_days,
         e.requested_help
       FROM check_in_entries e
       JOIN check_ins ci ON ci.id = e.check_in_id
       JOIN goals g ON g.id = e.goal_id
       WHERE ci.cycle_id = $1
         AND (
           $2::boolean
           OR ci.group_member_id = $3
           OR (e.status = 'stuck' AND e.requested_help = TRUE)
         )
       ORDER BY g.is_anchor DESC, g.created_at ASC, e.id ASC`,
      [cycle.id, muralUnlocked, current.membership.id],
    );

    const authorizedEntries = visibleEntryRows.filter((entry) =>
      can(current, "read:peer_entry", {
        groupId,
        ownerMemberId: entry.owner_member_id,
        cyclePhase: phase,
        viewerSubmittedCheckIn: viewerSubmitted,
        entryStatus: entry.status,
        entryRequestedHelp: entry.requested_help,
      }),
    );

    const visibleGoalIds = Array.from(
      new Set(authorizedEntries.map((entry) => entry.goal_id)),
    );
    const milestonesByGoal = new Map<
      string,
      Array<{ id: string; title: string }>
    >();
    if (visibleGoalIds.length > 0) {
      const { rows: completedMilestones } = await client.query<{
        id: string;
        goal_id: string;
        title: string;
      }>(
        `SELECT id, goal_id, title
         FROM goal_milestones
         WHERE completed_in_cycle_id = $1 AND goal_id = ANY($2::uuid[])
         ORDER BY position ASC, id ASC`,
        [cycle.id, visibleGoalIds],
      );
      for (const m of completedMilestones) {
        const list = milestonesByGoal.get(m.goal_id) ?? [];
        list.push({ id: m.id, title: m.title });
        milestonesByGoal.set(m.goal_id, list);
      }
    }

    // SQL-level comment isolation: while veiled, only comments linked to a stuck+help entry leave Postgres.
    const { rows: commentRows } = await client.query<{
      id: string;
      check_in_id: string;
      check_in_entry_id: string | null;
      group_member_id: string;
      member_name: string | null;
      body: string;
      created_at: Date;
    }>(
      `SELECT
         cm.id,
         cm.check_in_id,
         cm.check_in_entry_id,
         cm.group_member_id,
         u.name AS member_name,
         cm.body,
         cm.created_at
       FROM check_in_comments cm
       JOIN check_ins ci ON ci.id = cm.check_in_id
       JOIN group_members m ON m.id = cm.group_member_id
       JOIN users u ON u.id = m.user_id
       LEFT JOIN check_in_entries e ON e.id = cm.check_in_entry_id
       WHERE ci.cycle_id = $1
         AND (
           $2::boolean
           OR ci.group_member_id = $3
           OR (
             cm.check_in_entry_id IS NOT NULL
             AND e.status = 'stuck'
             AND e.requested_help = TRUE
           )
         )
       ORDER BY cm.created_at ASC, cm.id ASC`,
      [cycle.id, muralUnlocked, current.membership.id],
    );

    const { rows: reactionRows } = await client.query<{
      id: string;
      check_in_id: string;
      group_member_id: string;
      member_name: string | null;
      kind: ReactionKind;
      created_at: Date;
    }>(
      `SELECT
         r.id,
         r.check_in_id,
         r.group_member_id,
         u.name AS member_name,
         r.kind,
         r.created_at
       FROM check_in_reactions r
       JOIN check_ins ci ON ci.id = r.check_in_id
       JOIN group_members m ON m.id = r.group_member_id
       JOIN users u ON u.id = m.user_id
       WHERE ci.cycle_id = $1
         AND (
           $2::boolean
           OR ci.group_member_id = $3
           OR EXISTS (
             SELECT 1 FROM check_in_entries e
             WHERE e.check_in_id = ci.id AND e.status = 'stuck' AND e.requested_help = TRUE
           )
         )
       ORDER BY r.created_at ASC, r.id ASC`,
      [cycle.id, muralUnlocked, current.membership.id],
    );

    const entriesByCheckIn = new Map<string, typeof authorizedEntries>();
    for (const entry of authorizedEntries) {
      const list = entriesByCheckIn.get(entry.check_in_id) ?? [];
      list.push(entry);
      entriesByCheckIn.set(entry.check_in_id, list);
    }

    const commentsByCheckIn = new Map<string, typeof commentRows>();
    for (const comment of commentRows) {
      const list = commentsByCheckIn.get(comment.check_in_id) ?? [];
      list.push(comment);
      commentsByCheckIn.set(comment.check_in_id, list);
    }

    const reactionsByCheckIn = new Map<string, typeof reactionRows>();
    for (const reaction of reactionRows) {
      const list = reactionsByCheckIn.get(reaction.check_in_id) ?? [];
      list.push(reaction);
      reactionsByCheckIn.set(reaction.check_in_id, list);
    }

    const eligible =
      current.membership.firstEligibleCycleNumber !== null &&
      cycle.cycle_number >= current.membership.firstEligibleCycleNumber;

    return {
      cycle: { ...cycle, phase },
      viewer: {
        member_id: current.membership.id,
        eligible,
        submitted: viewerSubmitted,
        can_submit:
          !viewerSubmitted &&
          can(current, "create:checkin", {
            groupId,
            cycleNumber: cycle.cycle_number,
            cyclePhase: phase,
          }),
        can_edit:
          viewerSubmitted &&
          can(current, "edit:checkin", {
            groupId,
            cycleNumber: cycle.cycle_number,
            cyclePhase: phase,
            ownerMemberId: current.membership.id,
          }),
        check_in_id: viewerCheckIn?.id ?? null,
      },
      presence: presenceRows.map((p) => ({
        member_id: p.member_id,
        name: p.name,
        submitted: Boolean(p.check_in_id),
        submitted_at: p.submitted_at,
        submitted_in_grace: p.submitted_in_grace ?? false,
        edited_at: p.edited_at,
      })),
      check_ins: checkInRows.map((ci) => {
        const unlockedForCard = can(current, "read:peer_checkin", {
          groupId,
          ownerMemberId: ci.group_member_id,
          cyclePhase: phase,
          viewerSubmittedCheckIn: viewerSubmitted,
        });
        const cardEntries = (entriesByCheckIn.get(ci.id) ?? []).map((e) => ({
          id: e.id,
          goal_id: e.goal_id,
          goal_title: e.goal_title,
          is_anchor: e.is_anchor,
          measurement_type: e.measurement_type,
          unit: e.unit,
          baseline_value: toNumber(e.baseline_value),
          target_value: toNumber(e.target_value),
          direction: e.direction,
          status: e.status,
          reported_value: toNumber(e.reported_value),
          past_14_days: e.past_14_days,
          next_14_days: e.next_14_days,
          requested_help: e.requested_help,
          completed_milestones: milestonesByGoal.get(e.goal_id) ?? [],
        }));

        return {
          id: ci.id,
          member_id: ci.group_member_id,
          member_name: ci.member_name,
          submitted_at: ci.submitted_at,
          submitted_in_grace: ci.submitted_in_grace,
          edited_at: ci.edited_at,
          veiled: !unlockedForCard,
          entries: cardEntries,
          reactions: (reactionsByCheckIn.get(ci.id) ?? []).map((r) => ({
            id: r.id,
            member_id: r.group_member_id,
            member_name: r.member_name,
            kind: r.kind,
            created_at: r.created_at,
          })),
          comments: (commentsByCheckIn.get(ci.id) ?? []).map((cm) => ({
            id: cm.id,
            check_in_entry_id: cm.check_in_entry_id,
            member_id: cm.group_member_id,
            member_name: cm.member_name,
            body: cm.body,
            created_at: cm.created_at,
          })),
        };
      }),
    };
  });
}

async function loadCheckInAccessContext(
  client: QueryExecutor,
  groupId: string,
  checkInId: string,
  viewerMemberId: string,
) {
  const {
    rows: [row],
  } = await client.query<{
    check_in_id: string;
    owner_member_id: string;
    cycle_id: string;
    opens_at: Date;
    closes_at: Date;
    grace_ends_at: Date;
    now: Date;
    viewer_submitted: boolean;
    has_help_entry: boolean;
  }>(
    `SELECT
       ci.id AS check_in_id,
       ci.group_member_id AS owner_member_id,
       c.id AS cycle_id,
       c.opens_at,
       c.closes_at,
       c.grace_ends_at,
       statement_timestamp() AS now,
       EXISTS (
         SELECT 1 FROM check_ins v
         WHERE v.cycle_id = c.id AND v.group_member_id = $3
       ) AS viewer_submitted,
       EXISTS (
         SELECT 1 FROM check_in_entries e
         WHERE e.check_in_id = ci.id AND e.status = 'stuck' AND e.requested_help = TRUE
       ) AS has_help_entry
     FROM check_ins ci
     JOIN check_in_cycles c ON c.id = ci.cycle_id
     WHERE ci.id = $1 AND c.group_id = $2`,
    [checkInId, groupId, viewerMemberId],
  );

  if (!row) {
    throw new NotFoundError({ message: "Check-in não encontrado." });
  }

  const nowMs = row.now.getTime();
  const phase =
    nowMs < row.opens_at.getTime()
      ? ("scheduled" as const)
      : nowMs < row.closes_at.getTime()
        ? ("open" as const)
        : nowMs < row.grace_ends_at.getTime()
          ? ("grace" as const)
          : ("closed" as const);

  return {
    checkInId: row.check_in_id,
    ownerMemberId: row.owner_member_id,
    phase,
    viewerSubmitted: row.viewer_submitted,
    hasHelpEntry: row.has_help_entry,
  };
}

export function addReaction(
  actor: AuthenticatedActor,
  groupId: string,
  checkInId: string,
  input: z.infer<typeof createReactionSchema>,
) {
  return withCurrentGroup(actor, groupId, "write", async (client, current) => {
    assertCan(current, "read:mural", { groupId });
    const ctx = await loadCheckInAccessContext(
      client,
      groupId,
      checkInId,
      current.membership.id,
    );

    const canReadCard = can(current, "read:peer_checkin", {
      groupId,
      ownerMemberId: ctx.ownerMemberId,
      cyclePhase: ctx.phase,
      viewerSubmittedCheckIn: ctx.viewerSubmitted,
    });
    const canReactToHelp =
      (ctx.phase === "open" || ctx.phase === "grace") && ctx.hasHelpEntry;

    if (!canReadCard && !canReactToHelp) {
      throw new ForbiddenError({
        message: "Envie seu check-in antes de reagir aos relatos do grupo.",
      });
    }

    const {
      rows: [reaction],
    } = await client.query<{
      id: string;
      check_in_id: string;
      group_member_id: string;
      kind: ReactionKind;
      created_at: Date;
    }>(
      `INSERT INTO check_in_reactions (check_in_id, group_member_id, kind)
       VALUES ($1, $2, $3)
       ON CONFLICT (check_in_id, group_member_id, kind)
       DO UPDATE SET kind = EXCLUDED.kind
       RETURNING id, check_in_id, group_member_id, kind, created_at`,
      [ctx.checkInId, current.membership.id, input.kind],
    );

    return {
      reaction: {
        id: reaction.id,
        check_in_id: reaction.check_in_id,
        member_id: reaction.group_member_id,
        kind: reaction.kind,
        created_at: reaction.created_at,
      },
    };
  });
}

export function removeReaction(
  actor: AuthenticatedActor,
  groupId: string,
  checkInId: string,
  kind: ReactionKind,
) {
  return withCurrentGroup(actor, groupId, "write", async (client, current) => {
    assertCan(current, "read:mural", { groupId });
    const ctx = await loadCheckInAccessContext(
      client,
      groupId,
      checkInId,
      current.membership.id,
    );

    const result = await client.query(
      `DELETE FROM check_in_reactions
       WHERE check_in_id = $1 AND group_member_id = $2 AND kind = $3`,
      [ctx.checkInId, current.membership.id, kind],
    );

    if (!result.rowCount) {
      throw new NotFoundError({ message: "Reação não encontrada." });
    }

    return { ok: true };
  });
}

export function addComment(
  actor: AuthenticatedActor,
  groupId: string,
  checkInId: string,
  input: z.infer<typeof createCommentSchema>,
) {
  return withCurrentGroup(actor, groupId, "write", async (client, current) => {
    assertCan(current, "read:mural", { groupId });
    const ctx = await loadCheckInAccessContext(
      client,
      groupId,
      checkInId,
      current.membership.id,
    );

    if (input.check_in_entry_id) {
      const {
        rows: [entry],
      } = await client.query<{
        id: string;
        status: CheckInEntryStatus;
        requested_help: boolean;
      }>(
        `SELECT id, status, requested_help
         FROM check_in_entries
         WHERE id = $1 AND check_in_id = $2`,
        [input.check_in_entry_id, ctx.checkInId],
      );
      if (!entry) {
        throw new NotFoundError({
          message: "Entrada de check-in não encontrada.",
        });
      }
      assertCan(current, "read:peer_entry", {
        groupId,
        ownerMemberId: ctx.ownerMemberId,
        cyclePhase: ctx.phase,
        viewerSubmittedCheckIn: ctx.viewerSubmitted,
        entryStatus: entry.status,
        entryRequestedHelp: entry.requested_help,
      });
    } else {
      assertCan(current, "read:peer_checkin", {
        groupId,
        ownerMemberId: ctx.ownerMemberId,
        cyclePhase: ctx.phase,
        viewerSubmittedCheckIn: ctx.viewerSubmitted,
      });
    }

    const {
      rows: [comment],
    } = await client.query<{
      id: string;
      check_in_id: string;
      check_in_entry_id: string | null;
      group_member_id: string;
      body: string;
      created_at: Date;
    }>(
      `INSERT INTO check_in_comments (
         check_in_id, check_in_entry_id, group_member_id, body
       )
       VALUES ($1, $2, $3, $4)
       RETURNING id, check_in_id, check_in_entry_id, group_member_id, body, created_at`,
      [
        ctx.checkInId,
        input.check_in_entry_id ?? null,
        current.membership.id,
        input.body,
      ],
    );

    return {
      comment: {
        id: comment.id,
        check_in_id: comment.check_in_id,
        check_in_entry_id: comment.check_in_entry_id,
        member_id: comment.group_member_id,
        member_name: current.user.name,
        body: comment.body,
        created_at: comment.created_at,
      },
    };
  });
}
