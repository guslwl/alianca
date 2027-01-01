import { z } from "zod";
import database, { type QueryExecutor } from "@/infra/database";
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
  type CyclePhase,
} from "@/models/authorization";
import { getCycleForGroup, type CycleRow } from "@/models/cycle";
import { numericAmount, toNumber } from "@/models/goal";
import { withCurrentGroup, type MemberActor } from "@/models/group";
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
    entries: z.array(checkInEntrySchema).min(1).max(50),
  })
  .refine(
    (payload) =>
      new Set(payload.entries.map((entry) => entry.goal_id)).size ===
      payload.entries.length,
    "Não repita a mesma meta no check-in.",
  );

type CheckInEntryInput = z.infer<typeof checkInEntrySchema>;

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
  help_notified_at: Date | null;
}

interface HelpDispatchJob {
  cycleId: string;
  memberId: string;
  requesterName: string;
  groupName: string;
  entryIds: string[];
  recipientEmails: string[];
}

const checkInColumns =
  "id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at";
const goalStateColumns = `id, is_anchor, status, title, measurement_type, direction,
  baseline_value, target_value, current_value, unit, deadline_at, passes_remaining`;

export function groupBy<T>(
  items: T[],
  keyOf: (item: T) => string,
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  }
  return map;
}

export function viewerCycleCapabilities(
  actor: MemberActor,
  groupId: string,
  cycle: Pick<CycleRow, "cycle_number">,
  phase: CyclePhase,
  submitted: boolean,
) {
  const eligible =
    actor.membership.firstEligibleCycleNumber !== null &&
    cycle.cycle_number >= actor.membership.firstEligibleCycleNumber;
  return {
    eligible,
    can_submit:
      !submitted &&
      can(actor, "create:checkin", {
        groupId,
        cycleNumber: cycle.cycle_number,
        cyclePhase: phase,
      }),
    can_edit:
      submitted &&
      can(actor, "edit:checkin", {
        groupId,
        cycleNumber: cycle.cycle_number,
        cyclePhase: phase,
        ownerMemberId: actor.membership.id,
      }),
  };
}

function normalizeEntryFields(entry: CheckInEntryInput) {
  return {
    reportedValue:
      entry.status === "breather" ? null : (entry.reported_value ?? null),
    past14: entry.status === "breather" ? null : entry.past_14_days,
    next14:
      entry.status === "on_track"
        ? entry.next_14_days
        : entry.status === "stuck"
          ? (entry.next_14_days ?? null)
          : null,
    requestedHelp: entry.status === "stuck" ? entry.requested_help : false,
  };
}

function validateEntryForGoal(entry: CheckInEntryInput, goal: GoalStateRow) {
  if (entry.status === "breather") return;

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
  } else if (entry.reported_value !== undefined) {
    throw new ValidationError({
      message: "Valor numérico só se aplica a metas numéricas.",
    });
  }
}

function computeNextGoalStatus(
  entry: CheckInEntryInput,
  goal: GoalStateRow,
  prev?: CheckInEntryRow,
): GoalStateRow["status"] {
  if (entry.status === "completed") return "completed";
  if (prev?.status === "completed") return "active";
  return goal.status;
}

function validateEntriesForSave(
  entries: CheckInEntryInput[],
  eligibleGoals: GoalStateRow[],
  goalsById: Map<string, GoalStateRow>,
  prevByGoal: Map<string, CheckInEntryRow>,
  mode: "create" | "edit",
) {
  if (
    entries.length !== eligibleGoals.length ||
    entries.some((entry) => !goalsById.has(entry.goal_id))
  ) {
    throw new ValidationError({
      message:
        mode === "create"
          ? "Envie uma entrada para cada meta ativa."
          : "Envie uma entrada para cada meta ativa ou já incluída neste check-in.",
    });
  }

  let resultingActiveCount = 0;
  let resultingActiveAnchors = 0;

  for (const entry of entries) {
    const goal = goalsById.get(entry.goal_id)!;
    const prev = prevByGoal.get(entry.goal_id);
    validateEntryForGoal(entry, goal);

    if (prev?.status !== "breather" && entry.status === "breather") {
      if (goal.passes_remaining <= 0) {
        throw new ConflictError({
          message: `Você já usou todos os passes de respiro da meta "${goal.title}".`,
        });
      }
    }

    const nextStatus = computeNextGoalStatus(entry, goal, prev);
    if (nextStatus === "active") {
      resultingActiveCount += 1;
      if (goal.is_anchor) {
        resultingActiveAnchors += 1;
      }
    }
  }

  if (resultingActiveAnchors > 1) {
    throw new ConflictError({
      message:
        "Não é possível manter mais de uma meta âncora ativa simultaneamente.",
    });
  }
  if (resultingActiveCount > 5) {
    throw new ConflictError({
      message: "Você já atingiu o limite de cinco metas ativas.",
    });
  }
}

function planMilestoneDiff(
  entries: CheckInEntryInput[],
  goalsById: Map<string, GoalStateRow>,
  milestonesByGoal: Map<string, MilestoneRow[]>,
  cycleId: string,
  mode: "create" | "edit",
) {
  const toUncheck: string[] = [];
  const toCheck: string[] = [];

  for (const entry of entries) {
    const goal = goalsById.get(entry.goal_id)!;
    if (goal.measurement_type !== "milestones") continue;
    const goalMilestones = milestonesByGoal.get(goal.id) ?? [];
    const byId = new Map(goalMilestones.map((m) => [m.id, m]));

    if (entry.status === "breather") {
      if (mode === "edit") {
        for (const m of goalMilestones) {
          if (m.completed_in_cycle_id === cycleId) toUncheck.push(m.id);
        }
      }
      continue;
    }

    // In edit mode, omitting completed_milestone_ids preserves milestones checked in this cycle.
    if (mode === "edit" && entry.completed_milestone_ids === undefined) {
      continue;
    }

    const desiredIds = entry.completed_milestone_ids ?? [];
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
          message:
            "Um marco concluído em ciclo anterior não pode ser reenviado.",
        });
      }
    }

    const desiredSet = new Set(desiredIds);
    if (mode === "edit") {
      for (const m of goalMilestones) {
        if (m.completed_in_cycle_id === cycleId && !desiredSet.has(m.id)) {
          toUncheck.push(m.id);
        }
      }
    }
    for (const id of desiredIds) {
      if (byId.get(id)?.completed_at === null) toCheck.push(id);
    }
  }

  return { toUncheck, toCheck };
}

async function dispatchHelpEmails(job: HelpDispatchJob | null) {
  if (!job || job.recipientEmails.length === 0 || job.entryIds.length === 0) {
    return;
  }

  const { origin } = getAuthEnv();
  const muralUrl = `${origin}/mural`;
  const keySuffix = [...job.entryIds].sort().join(",");

  const results = await Promise.allSettled(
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

  let succeeded = 0;
  for (const outcome of results) {
    if (outcome.status === "fulfilled") {
      succeeded += 1;
    } else {
      console.error(
        "Help request email delivery failed",
        outcome.reason instanceof Error ? outcome.reason.name : "UnknownError",
      );
    }
  }

  // If every delivery failed (e.g. transient provider outage), release the flag
  // so a subsequent edit or retry can notify the group.
  if (succeeded === 0) {
    await database
      .query({
        text: `UPDATE check_in_entries
               SET help_notified_at = NULL
               WHERE id = ANY($1::uuid[])`,
        values: [job.entryIds],
      })
      .catch(() => {});
  }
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
    } = await client.query<CheckInRow>(
      `SELECT ${checkInColumns}
       FROM check_ins
       WHERE cycle_id = $1 AND group_member_id = $2`,
      [cycle.id, current.membership.id],
    );

    const { rows: goals } = await client.query<GoalStateRow>(
      `SELECT ${goalStateColumns}
       FROM goals g
       WHERE g.group_member_id = $1
         AND (
           g.status = 'active'
           OR (g.status = 'completed' AND $2::uuid IS NOT NULL AND EXISTS (
             SELECT 1 FROM check_in_entries e
             WHERE e.check_in_id = $2 AND e.goal_id = g.id
           ))
         )
       ORDER BY g.is_anchor DESC, g.created_at ASC, g.id ASC`,
      [current.membership.id, existing?.id ?? null],
    );

    const goalIds = goals.map((g) => g.id);
    const previousCommitmentByGoal = new Map<
      string,
      { text: string; cycle_number: number; submitted_at: Date }
    >();

    const milestonesByGoal =
      goalIds.length > 0
        ? groupBy(
            (
              await client.query<MilestoneRow>(
                `SELECT id, goal_id, title, position, completed_at, completed_in_cycle_id
                 FROM goal_milestones
                 WHERE goal_id = ANY($1::uuid[])
                 ORDER BY position ASC, id ASC`,
                [goalIds],
              )
            ).rows,
            (m) => m.goal_id,
          )
        : new Map<string, MilestoneRow[]>();

    if (goalIds.length > 0) {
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

    let checkIn = null;
    if (existing) {
      const { rows: existingEntries } = await client.query<
        CheckInEntryRow & { goal_title: string; is_anchor: boolean }
      >(
        `SELECT e.id, e.check_in_id, e.goal_id, g.title AS goal_title, g.is_anchor,
                e.status, e.reported_value, e.past_14_days, e.next_14_days,
                e.requested_help, e.help_notified_at
         FROM check_in_entries e
         JOIN goals g ON g.id = e.goal_id
         WHERE e.check_in_id = $1
         ORDER BY g.is_anchor DESC, g.created_at ASC, e.id ASC`,
        [existing.id],
      );

      // Include completed milestones for all entries (including goals archived after close).
      const entryGoalIds = existingEntries.map((e) => e.goal_id);
      const completedInCycle =
        entryGoalIds.length > 0
          ? groupBy(
              (
                await client.query<{
                  id: string;
                  goal_id: string;
                  title: string;
                }>(
                  `SELECT id, goal_id, title
                   FROM goal_milestones
                   WHERE completed_in_cycle_id = $1 AND goal_id = ANY($2::uuid[])
                   ORDER BY position ASC, id ASC`,
                  [cycle.id, entryGoalIds],
                )
              ).rows,
              (m) => m.goal_id,
            )
          : new Map<
              string,
              Array<{ id: string; goal_id: string; title: string }>
            >();

      checkIn = {
        ...existing,
        entries: existingEntries.map((e) => ({
          id: e.id,
          goal_id: e.goal_id,
          goal_title: e.goal_title,
          is_anchor: e.is_anchor,
          status: e.status,
          reported_value: toNumber(e.reported_value),
          past_14_days: e.past_14_days,
          next_14_days: e.next_14_days,
          requested_help: e.requested_help,
          completed_milestones: (completedInCycle.get(e.goal_id) ?? []).map(
            ({ id, title }) => ({ id, title }),
          ),
        })),
      };
    }

    const {
      rows: [capsuleMeta],
    } = await client.query<{ has_hope_note: boolean }>(
      `SELECT (hope_note IS NOT NULL) AS has_hope_note
       FROM group_members WHERE id = $1`,
      [current.membership.id],
    );

    const caps = viewerCycleCapabilities(
      current,
      groupId,
      cycle,
      phase,
      Boolean(existing),
    );

    return {
      cycle: { ...cycle, phase },
      ...caps,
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

async function saveCheckIn(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
  input: z.infer<typeof submitCheckInSchema>,
  mode: "create" | "edit",
) {
  let helpJob: HelpDispatchJob | null = null;

  const result = await withCurrentGroup(
    actor,
    groupId,
    "member-write",
    async (client, current, group) => {
      if (current.membership.status !== "active") {
        throw new ForbiddenError();
      }
      if (group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está ativo." });
      }

      const { cycle, phase, now } = await getCycleForGroup(
        client,
        groupId,
        cycleId,
        { forShare: true },
      );

      if (mode === "create") {
        assertCan(current, "create:checkin", {
          groupId,
          cycleNumber: cycle.cycle_number,
          cyclePhase: phase,
        });
      } else {
        assertCan(current, "edit:checkin", {
          groupId,
          cycleNumber: cycle.cycle_number,
          cyclePhase: phase,
          ownerMemberId: current.membership.id,
        });
      }

      if (cycle.closed_processed_at !== null) {
        throw new ConflictError({ message: "Esta quinzena já foi encerrada." });
      }

      const {
        rows: [existingCheckIn],
      } = await client.query<CheckInRow>(
        `SELECT ${checkInColumns}
         FROM check_ins
         WHERE cycle_id = $1 AND group_member_id = $2
         FOR UPDATE`,
        [cycle.id, current.membership.id],
      );

      if (mode === "create" && existingCheckIn) {
        throw new ConflictError({
          message: "Você já enviou o check-in desta quinzena.",
        });
      }
      if (mode === "edit" && !existingCheckIn) {
        throw new NotFoundError({
          message: "Envie seu check-in antes de editar.",
        });
      }

      const prevEntries =
        mode === "edit" && existingCheckIn
          ? (
              await client.query<CheckInEntryRow>(
                `SELECT id, check_in_id, goal_id, status, reported_value,
                        past_14_days, next_14_days, requested_help, help_notified_at
                 FROM check_in_entries
                 WHERE check_in_id = $1
                 FOR UPDATE`,
                [existingCheckIn.id],
              )
            ).rows
          : [];
      const prevByGoal = new Map(prevEntries.map((e) => [e.goal_id, e]));

      const { rows: eligibleGoals } = await client.query<GoalStateRow>(
        mode === "create"
          ? `SELECT ${goalStateColumns}
             FROM goals
             WHERE group_member_id = $1 AND status = 'active'
             ORDER BY is_anchor DESC, created_at ASC, id ASC
             FOR UPDATE`
          : `SELECT ${goalStateColumns}
             FROM goals
             WHERE group_member_id = $1
               AND (status = 'active' OR (status = 'completed' AND id = ANY($2::uuid[])))
             ORDER BY is_anchor DESC, created_at ASC, id ASC
             FOR UPDATE`,
        mode === "create"
          ? [current.membership.id]
          : [current.membership.id, prevEntries.map((e) => e.goal_id)],
      );

      if (mode === "create" && eligibleGoals.length === 0) {
        throw new ConflictError({
          message: "Crie ou promova uma meta ativa antes de enviar o check-in.",
        });
      }

      const goalsById = new Map(eligibleGoals.map((g) => [g.id, g]));
      validateEntriesForSave(
        input.entries,
        eligibleGoals,
        goalsById,
        prevByGoal,
        mode,
      );

      const milestoneGoalIds = eligibleGoals
        .filter((g) => g.measurement_type === "milestones")
        .map((g) => g.id);
      const allMilestones =
        milestoneGoalIds.length > 0
          ? (
              await client.query<MilestoneRow>(
                `SELECT id, goal_id, title, position, completed_at, completed_in_cycle_id
                 FROM goal_milestones
                 WHERE goal_id = ANY($1::uuid[])
                 ORDER BY position ASC, id ASC
                 FOR UPDATE`,
                [milestoneGoalIds],
              )
            ).rows
          : [];
      const { toUncheck, toCheck } = planMilestoneDiff(
        input.entries,
        goalsById,
        groupBy(allMilestones, (m) => m.goal_id),
        cycle.id,
        mode,
      );

      const checkIn = (
        mode === "create"
          ? await client.query<CheckInRow>(
              `INSERT INTO check_ins (cycle_id, group_member_id, submitted_at, submitted_in_grace)
               VALUES ($1, $2, $3, $4)
               RETURNING ${checkInColumns}`,
              [cycle.id, current.membership.id, now, phase === "grace"],
            )
          : await client.query<CheckInRow>(
              `UPDATE check_ins SET edited_at = $2 WHERE id = $1 RETURNING ${checkInColumns}`,
              [existingCheckIn!.id, now],
            )
      ).rows[0];

      const newHelpEntryIds: string[] = [];
      const savedEntriesByGoal = new Map<
        string,
        {
          id: string;
          goal_id: string;
          status: CheckInEntryStatus;
          reported_value: number | null;
          past_14_days: string | null;
          next_14_days: string | null;
          requested_help: boolean;
        }
      >();
      const pendingGoalUpdates: Array<{
        goal: GoalStateRow;
        passDelta: number;
        nextGoalStatus: GoalStateRow["status"];
        needsNumericUpdate: boolean;
      }> = [];

      for (const entry of input.entries) {
        const goal = goalsById.get(entry.goal_id)!;
        const prev = prevByGoal.get(entry.goal_id);
        const { reportedValue, past14, next14, requestedHelp } =
          normalizeEntryFields(entry);
        const shouldNotifyHelp = requestedHelp && !prev?.help_notified_at;
        const nextHelpNotifiedAt = shouldNotifyHelp
          ? now
          : (prev?.help_notified_at ?? null);

        let entryId: string;
        if (prev) {
          await client.query(
            `UPDATE check_in_entries
             SET status = $2, reported_value = $3, past_14_days = $4,
                 next_14_days = $5, requested_help = $6, help_notified_at = $7
             WHERE id = $1`,
            [
              prev.id,
              entry.status,
              reportedValue,
              past14,
              next14,
              requestedHelp,
              nextHelpNotifiedAt,
            ],
          );
          entryId = prev.id;
        } else {
          entryId = (
            await client.query<{ id: string }>(
              `INSERT INTO check_in_entries (
                 check_in_id, goal_id, status, reported_value,
                 past_14_days, next_14_days, requested_help, help_notified_at
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
               RETURNING id`,
              [
                checkIn.id,
                goal.id,
                entry.status,
                reportedValue,
                past14,
                next14,
                requestedHelp,
                nextHelpNotifiedAt,
              ],
            )
          ).rows[0].id;
        }

        if (shouldNotifyHelp) newHelpEntryIds.push(entryId);

        const passDelta =
          prev?.status === "breather" && entry.status !== "breather"
            ? 1
            : prev?.status !== "breather" && entry.status === "breather"
              ? -1
              : 0;
        const nextGoalStatus = computeNextGoalStatus(entry, goal, prev);
        const needsNumericUpdate =
          goal.measurement_type === "numeric" &&
          (reportedValue !== null || mode === "edit");

        if (
          passDelta !== 0 ||
          nextGoalStatus !== goal.status ||
          needsNumericUpdate
        ) {
          pendingGoalUpdates.push({
            goal,
            passDelta,
            nextGoalStatus,
            needsNumericUpdate,
          });
        }

        savedEntriesByGoal.set(goal.id, {
          id: entryId,
          goal_id: goal.id,
          status: entry.status,
          reported_value: reportedValue,
          past_14_days: past14,
          next_14_days: next14,
          requested_help: requestedHelp,
        });
      }

      // Apply completions before reactivations so an atomic anchor swap never
      // collides transiently with uq_member_single_active_anchor.
      pendingGoalUpdates.sort((a, b) =>
        a.nextGoalStatus === b.nextGoalStatus
          ? 0
          : a.nextGoalStatus === "completed"
            ? -1
            : 1,
      );

      for (const {
        goal,
        passDelta,
        nextGoalStatus,
        needsNumericUpdate,
      } of pendingGoalUpdates) {
        await client.query(
          `UPDATE goals
           SET
             passes_remaining = passes_remaining + $2,
             status = $3,
             completed_at = CASE
               WHEN $3 = 'completed' THEN COALESCE(completed_at, $4)
               ELSE NULL
             END,
             current_value = CASE
               WHEN NOT $5::boolean THEN current_value
               ELSE COALESCE(
                 (
                   SELECT e.reported_value
                   FROM check_in_entries e
                   JOIN check_ins ci ON ci.id = e.check_in_id
                   JOIN check_in_cycles c ON c.id = ci.cycle_id
                   WHERE e.goal_id = goals.id AND e.reported_value IS NOT NULL
                   ORDER BY c.cycle_number DESC
                   LIMIT 1
                 ),
                 baseline_value
               )
             END
           WHERE id = $1`,
          [goal.id, passDelta, nextGoalStatus, now, needsNumericUpdate],
        );
      }

      if (toUncheck.length > 0) {
        await client.query(
          `UPDATE goal_milestones
           SET completed_at = NULL, completed_in_cycle_id = NULL
           WHERE id = ANY($1::uuid[])`,
          [toUncheck],
        );
      }
      if (toCheck.length > 0) {
        await client.query(
          `UPDATE goal_milestones
           SET completed_at = $2, completed_in_cycle_id = $3
           WHERE id = ANY($1::uuid[])`,
          [toCheck, now, cycle.id],
        );
      }

      if (newHelpEntryIds.length > 0) {
        helpJob = {
          cycleId: cycle.id,
          memberId: current.membership.id,
          requesterName: current.user.name ?? "Alguém do grupo",
          groupName: group.name,
          entryIds: newHelpEntryIds,
          recipientEmails: await collectPeerEmails(
            client,
            groupId,
            current.membership.id,
          ),
        };
      }

      const uncheckedSet = new Set(toUncheck);
      const checkedSet = new Set(toCheck);
      const completedInCycleByGoal = groupBy(
        allMilestones.filter((m) =>
          checkedSet.has(m.id)
            ? true
            : uncheckedSet.has(m.id)
              ? false
              : m.completed_in_cycle_id === cycle.id,
        ),
        (m) => m.goal_id,
      );

      return {
        check_in: {
          ...checkIn,
          entries: eligibleGoals
            .map((goal) => {
              const saved = savedEntriesByGoal.get(goal.id);
              if (!saved) return null;
              return {
                ...saved,
                goal_title: goal.title,
                is_anchor: goal.is_anchor,
                completed_milestones: (
                  completedInCycleByGoal.get(goal.id) ?? []
                ).map(({ id, title }) => ({ id, title })),
              };
            })
            .filter((entry): entry is NonNullable<typeof entry> =>
              Boolean(entry),
            ),
        },
      };
    },
  );

  await dispatchHelpEmails(helpJob);
  return result;
}

export function submitCheckIn(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
  input: z.infer<typeof submitCheckInSchema>,
) {
  return saveCheckIn(actor, groupId, cycleId, input, "create");
}

export function editCheckIn(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
  input: z.infer<typeof submitCheckInSchema>,
) {
  return saveCheckIn(actor, groupId, cycleId, input, "edit");
}
