import { z } from "zod";
import type { QueryExecutor } from "@/infra/database";
import { sendHelpRequestEmail } from "@/infra/email";
import { getAuthEnv } from "@/infra/env";
import { ConflictError, NotFoundError, ValidationError } from "@/infra/errors";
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
    entries: z.array(checkInEntrySchema).min(1).max(10),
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

  for (const outcome of results) {
    if (outcome.status === "rejected") {
      console.error(
        "Help request email delivery failed",
        outcome.reason instanceof Error ? outcome.reason.name : "UnknownError",
      );
    }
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

function serializeOwnCheckIn(
  checkIn: CheckInRow,
  entries: Array<{
    id: string;
    goal_id: string;
    status: CheckInEntryStatus;
    reported_value: number | null;
    past_14_days: string | null;
    next_14_days: string | null;
    requested_help: boolean;
  }>,
  goalsById: Map<string, GoalStateRow>,
  completedMilestonesByGoal: Map<string, Array<{ id: string; title: string }>>,
) {
  return {
    id: checkIn.id,
    cycle_id: checkIn.cycle_id,
    group_member_id: checkIn.group_member_id,
    submitted_at: checkIn.submitted_at,
    submitted_in_grace: checkIn.submitted_in_grace,
    edited_at: checkIn.edited_at,
    entries: entries.map((entry) => {
      const goal = goalsById.get(entry.goal_id)!;
      return {
        id: entry.id,
        goal_id: entry.goal_id,
        goal_title: goal.title,
        is_anchor: goal.is_anchor,
        status: entry.status,
        reported_value: entry.reported_value,
        past_14_days: entry.past_14_days,
        next_14_days: entry.next_14_days,
        requested_help: entry.requested_help,
        completed_milestones:
          completedMilestonesByGoal.get(entry.goal_id) ?? [],
      };
    }),
  };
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
      `SELECT id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at
       FROM check_ins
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
           OR (g.status = 'completed' AND $2::uuid IS NOT NULL AND EXISTS (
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
      for (const [goalId, list] of groupBy(milestones, (m) => m.goal_id)) {
        milestonesByGoal.set(goalId, list);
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

    let checkIn = null;
    if (existing) {
      const { rows: existingEntries } = await client.query<CheckInEntryRow>(
        `SELECT e.id, e.check_in_id, e.goal_id, e.status, e.reported_value,
                e.past_14_days, e.next_14_days, e.requested_help, e.help_notified_at
         FROM check_in_entries e
         JOIN goals g ON g.id = e.goal_id
         WHERE e.check_in_id = $1
         ORDER BY g.is_anchor DESC, g.created_at ASC, e.id ASC`,
        [existing.id],
      );
      const goalsById = new Map(goals.map((g) => [g.id, g]));
      const completedInCycle = new Map<
        string,
        Array<{ id: string; title: string }>
      >();
      for (const [goalId, list] of milestonesByGoal) {
        const done = list
          .filter((m) => m.completed_in_cycle_id === cycle.id)
          .map((m) => ({ id: m.id, title: m.title }));
        if (done.length > 0) completedInCycle.set(goalId, done);
      }
      checkIn = serializeOwnCheckIn(
        existing,
        existingEntries
          .filter((e) => goalsById.has(e.goal_id))
          .map((e) => ({
            id: e.id,
            goal_id: e.goal_id,
            status: e.status,
            reported_value: toNumber(e.reported_value),
            past_14_days: e.past_14_days,
            next_14_days: e.next_14_days,
            requested_help: e.requested_help,
          })),
        goalsById,
        completedInCycle,
      );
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
      if (group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está ativo." });
      }

      const { cycle, phase, now } = await getCycleForGroup(
        client,
        groupId,
        cycleId,
        { forShare: true },
      );

      if (cycle.closed_processed_at !== null) {
        throw new ConflictError({
          message: "Esta quinzena já foi encerrada.",
        });
      }

      const {
        rows: [existingCheckIn],
      } = await client.query<CheckInRow>(
        `SELECT id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at
         FROM check_ins
         WHERE cycle_id = $1 AND group_member_id = $2
         FOR UPDATE`,
        [cycle.id, current.membership.id],
      );

      if (mode === "create") {
        assertCan(current, "create:checkin", {
          groupId,
          cycleNumber: cycle.cycle_number,
          cyclePhase: phase,
        });
        if (existingCheckIn) {
          throw new ConflictError({
            message: "Você já enviou o check-in desta quinzena.",
          });
        }
      } else {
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
          ? `SELECT id, is_anchor, status, title, measurement_type, direction,
                    baseline_value, target_value, current_value, unit,
                    deadline_at, passes_remaining
             FROM goals
             WHERE group_member_id = $1 AND status = 'active'
             ORDER BY is_anchor DESC, created_at ASC, id ASC
             FOR UPDATE`
          : `SELECT id, is_anchor, status, title, measurement_type, direction,
                    baseline_value, target_value, current_value, unit,
                    deadline_at, passes_remaining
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
      if (
        input.entries.length !== eligibleGoals.length ||
        input.entries.some((entry) => !goalsById.has(entry.goal_id))
      ) {
        throw new ValidationError({
          message:
            mode === "create"
              ? "Envie uma entrada para cada meta ativa."
              : "Envie uma entrada para cada meta ativa ou já incluída neste check-in.",
        });
      }

      // Pre-validate all entries, active-goal cap, anchor uniqueness, and passes before mutating.
      let activeDelta = 0;
      const currentActiveCount = eligibleGoals.filter(
        (g) => g.status === "active",
      ).length;
      const activeAnchorIds = new Set(
        eligibleGoals
          .filter((g) => g.is_anchor && g.status === "active")
          .map((g) => g.id),
      );

      for (const entry of input.entries) {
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

        if (prev?.status === "completed" && entry.status !== "completed") {
          activeDelta += 1;
          if (goal.is_anchor) {
            const hasOtherAnchor = Array.from(activeAnchorIds).some(
              (id) => id !== goal.id,
            );
            if (hasOtherAnchor) {
              throw new ConflictError({
                message:
                  "Não é possível reabrir esta meta âncora porque outra meta âncora já está ativa.",
              });
            }
          }
        } else if (
          prev?.status !== "completed" &&
          entry.status === "completed" &&
          goal.status === "active"
        ) {
          activeDelta -= 1;
        }
      }

      if (currentActiveCount + activeDelta > 5) {
        throw new ConflictError({
          message: "Você já atingiu o limite de cinco metas ativas.",
        });
      }

      // Batch-load and validate milestones for all milestone goals before writing.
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
      const milestonesByGoal = groupBy(allMilestones, (m) => m.goal_id);
      const milestonesToUncheck: string[] = [];
      const milestonesToCheck: string[] = [];

      for (const entry of input.entries) {
        const goal = goalsById.get(entry.goal_id)!;
        if (goal.measurement_type !== "milestones") continue;
        const goalMilestones = milestonesByGoal.get(goal.id) ?? [];
        const byId = new Map(goalMilestones.map((m) => [m.id, m]));

        if (entry.status === "breather") {
          if (mode === "edit") {
            for (const m of goalMilestones) {
              if (m.completed_in_cycle_id === cycle.id) {
                milestonesToUncheck.push(m.id);
              }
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
            milestone.completed_in_cycle_id !== cycle.id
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
            if (m.completed_in_cycle_id === cycle.id && !desiredSet.has(m.id)) {
              milestonesToUncheck.push(m.id);
            }
          }
        }
        for (const id of desiredIds) {
          if (byId.get(id)?.completed_at === null) {
            milestonesToCheck.push(id);
          }
        }
      }

      // Persist check-in header using post-lock timestamp for consistency with phase & submitted_in_grace.
      let checkIn: CheckInRow;
      if (mode === "create") {
        const inserted = await client.query<CheckInRow>(
          `INSERT INTO check_ins (cycle_id, group_member_id, submitted_at, submitted_in_grace)
           VALUES ($1, $2, $3, $4)
           RETURNING id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at`,
          [cycle.id, current.membership.id, now, phase === "grace"],
        );
        checkIn = inserted.rows[0];
      } else {
        const updated = await client.query<CheckInRow>(
          `UPDATE check_ins
           SET edited_at = $2
           WHERE id = $1
           RETURNING id, cycle_id, group_member_id, submitted_at, submitted_in_grace, edited_at`,
          [existingCheckIn!.id, now],
        );
        checkIn = updated.rows[0];
      }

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
          const {
            rows: [insertedEntry],
          } = await client.query<{ id: string }>(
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
          );
          entryId = insertedEntry.id;
        }

        if (shouldNotifyHelp) {
          newHelpEntryIds.push(entryId);
        }

        const passDelta =
          prev?.status === "breather" && entry.status !== "breather"
            ? 1
            : prev?.status !== "breather" && entry.status === "breather"
              ? -1
              : 0;
        const nextGoalStatus =
          entry.status === "completed"
            ? "completed"
            : prev?.status === "completed"
              ? "active"
              : goal.status;
        const needsNumericUpdate =
          goal.measurement_type === "numeric" &&
          (reportedValue !== null || mode === "edit");

        if (
          passDelta !== 0 ||
          nextGoalStatus !== goal.status ||
          needsNumericUpdate
        ) {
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
                 WHEN measurement_type <> 'numeric' THEN current_value
                 WHEN $5::numeric IS NOT NULL THEN $5::numeric
                 WHEN $6::boolean THEN COALESCE(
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
                 ELSE current_value
               END
             WHERE id = $1`,
            [
              goal.id,
              passDelta,
              nextGoalStatus,
              now,
              reportedValue,
              mode === "edit",
            ],
          );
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

      if (milestonesToUncheck.length > 0) {
        await client.query(
          `UPDATE goal_milestones
           SET completed_at = NULL, completed_in_cycle_id = NULL
           WHERE id = ANY($1::uuid[])`,
          [milestonesToUncheck],
        );
      }
      if (milestonesToCheck.length > 0) {
        await client.query(
          `UPDATE goal_milestones
           SET completed_at = $2, completed_in_cycle_id = $3
           WHERE id = ANY($1::uuid[])`,
          [milestonesToCheck, now, cycle.id],
        );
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

      const uncheckedSet = new Set(milestonesToUncheck);
      const checkedSet = new Set(milestonesToCheck);
      const completedInCycleByGoal = new Map<
        string,
        Array<{ id: string; title: string }>
      >();
      for (const m of allMilestones) {
        const isDoneInCycle = checkedSet.has(m.id)
          ? true
          : uncheckedSet.has(m.id)
            ? false
            : m.completed_in_cycle_id === cycle.id;
        if (isDoneInCycle) {
          const list = completedInCycleByGoal.get(m.goal_id) ?? [];
          list.push({ id: m.id, title: m.title });
          completedInCycleByGoal.set(m.goal_id, list);
        }
      }

      const orderedEntries = eligibleGoals
        .map((g) => savedEntriesByGoal.get(g.id))
        .filter((e): e is NonNullable<typeof e> => Boolean(e));

      return {
        check_in: serializeOwnCheckIn(
          checkIn,
          orderedEntries,
          goalsById,
          completedInCycleByGoal,
        ),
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
