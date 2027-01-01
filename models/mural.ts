import { z } from "zod";
import type { QueryExecutor } from "@/infra/database";
import { ConflictError, ForbiddenError, NotFoundError } from "@/infra/errors";
import {
  assertCan,
  can,
  type AuthenticatedActor,
  type CheckInEntryStatus,
} from "@/models/authorization";
import { groupBy, viewerCycleCapabilities } from "@/models/checkin";
import { getCycleForGroup, getCyclePhase } from "@/models/cycle";
import { toNumber } from "@/models/goal";
import { withCurrentGroup } from "@/models/group";
import { requiredText } from "@/models/validation";

const MAX_COMMENTS_PER_CHECK_IN = 200;

export const reactionKindSchema = z.enum(["apoio", "forca", "olho"]);

export const createReactionSchema = z.strictObject({
  kind: reactionKindSchema,
});

export const createCommentSchema = z.strictObject({
  body: requiredText(1, 600),
  check_in_entry_id: z.uuid().optional(),
});

type ReactionKind = z.infer<typeof reactionKindSchema>;

export function getCycleMural(
  actor: AuthenticatedActor,
  groupId: string,
  cycleId: string,
) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
    assertCan(current, "read:mural", { groupId });
    const { cycle, phase } = await getCycleForGroup(client, groupId, cycleId);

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
         AND (
           (m.status = 'active'
            AND m.first_eligible_cycle_number IS NOT NULL
            AND m.first_eligible_cycle_number <= $3)
           OR ci.id IS NOT NULL
         )
       ORDER BY m.joined_at ASC, m.id ASC`,
      [groupId, cycle.id, cycle.cycle_number],
    );

    const checkInRows = presenceRows
      .filter(
        (
          p,
        ): p is typeof p & {
          check_in_id: string;
          submitted_at: Date;
          submitted_in_grace: boolean;
        } => p.check_in_id !== null && p.submitted_at !== null,
      )
      .sort(
        (a, b) =>
          b.submitted_at.getTime() - a.submitted_at.getTime() ||
          a.check_in_id.localeCompare(b.check_in_id),
      );

    const viewerCheckIn = checkInRows.find(
      (ci) => ci.member_id === current.membership.id,
    );
    const viewerSubmitted = Boolean(viewerCheckIn);
    const muralUnlocked = phase === "closed" || viewerSubmitted;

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
    const milestonesByGoal =
      visibleGoalIds.length > 0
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
                [cycle.id, visibleGoalIds],
              )
            ).rows,
            (m) => m.goal_id,
          )
        : new Map<
            string,
            Array<{ id: string; goal_id: string; title: string }>
          >();

    // SQL-level comment isolation: while veiled, only comments explicitly created
    // as replies to a stuck+help entry (is_help_reply = TRUE) leave Postgres.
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
             cm.is_help_reply = TRUE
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

    const entriesByCheckIn = groupBy(authorizedEntries, (e) => e.check_in_id);
    const commentsByCheckIn = groupBy(commentRows, (c) => c.check_in_id);
    const reactionsByCheckIn = groupBy(reactionRows, (r) => r.check_in_id);
    const caps = viewerCycleCapabilities(
      current,
      groupId,
      cycle,
      phase,
      viewerSubmitted,
    );

    return {
      cycle: { ...cycle, phase },
      viewer: {
        member_id: current.membership.id,
        submitted: viewerSubmitted,
        ...caps,
        check_in_id: viewerCheckIn?.check_in_id ?? null,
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
          ownerMemberId: ci.member_id,
          cyclePhase: phase,
          viewerSubmittedCheckIn: viewerSubmitted,
        });

        return {
          id: ci.check_in_id,
          member_id: ci.member_id,
          member_name: ci.name,
          submitted_at: ci.submitted_at,
          submitted_in_grace: ci.submitted_in_grace,
          edited_at: ci.edited_at,
          veiled: !unlockedForCard,
          entries: (entriesByCheckIn.get(ci.check_in_id) ?? []).map((e) => ({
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
            completed_milestones: (milestonesByGoal.get(e.goal_id) ?? []).map(
              ({ id, title }) => ({ id, title }),
            ),
          })),
          reactions: (reactionsByCheckIn.get(ci.check_in_id) ?? []).map(
            (r) => ({
              id: r.id,
              member_id: r.group_member_id,
              member_name: r.member_name,
              kind: r.kind,
              created_at: r.created_at,
            }),
          ),
          comments: (commentsByCheckIn.get(ci.check_in_id) ?? []).map((cm) => ({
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

// Acquires a row lock on check_ins (ordered strictly after groups -> group_members)
// and reads clock_timestamp() after lock acquisition to serialize with editCheckIn
// and concurrent comment cap checks without deadlock risk.
async function loadCheckInAccessContext(
  client: QueryExecutor,
  groupId: string,
  checkInId: string,
  viewerMemberId: string,
  lock: "FOR SHARE OF ci" | "FOR UPDATE OF ci",
) {
  const {
    rows: [row],
  } = await client.query<{
    check_in_id: string;
    owner_member_id: string;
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
       c.opens_at,
       c.closes_at,
       c.grace_ends_at,
       clock_timestamp() AS now,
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
     WHERE ci.id = $1 AND c.group_id = $2
     ${lock}`,
    [checkInId, groupId, viewerMemberId],
  );

  if (!row) {
    throw new NotFoundError({ message: "Check-in não encontrado." });
  }

  return {
    checkInId: row.check_in_id,
    ownerMemberId: row.owner_member_id,
    phase: getCyclePhase(row, row.now),
    now: row.now,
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
  return withCurrentGroup(
    actor,
    groupId,
    "read",
    async (client, current, group) => {
      assertCan(current, "read:mural", { groupId });
      if (group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está ativo." });
      }

      const ctx = await loadCheckInAccessContext(
        client,
        groupId,
        checkInId,
        current.membership.id,
        "FOR SHARE OF ci",
      );
      if (ctx.now.getTime() >= group.ends_at.getTime()) {
        throw new ConflictError({ message: "O grupo já foi encerrado." });
      }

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
        `INSERT INTO check_in_reactions (check_in_id, group_member_id, kind, created_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (check_in_id, group_member_id, kind)
         DO UPDATE SET kind = EXCLUDED.kind
         RETURNING id, check_in_id, group_member_id, kind, created_at`,
        [ctx.checkInId, current.membership.id, input.kind, ctx.now],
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
    },
  );
}

export function removeReaction(
  actor: AuthenticatedActor,
  groupId: string,
  checkInId: string,
  kind: ReactionKind,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "read",
    async (client, current, group) => {
      assertCan(current, "read:mural", { groupId });
      if (group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está ativo." });
      }

      const {
        rows: [clock],
      } = await client.query<{ ended: boolean }>(
        "SELECT (statement_timestamp() >= $1) AS ended",
        [group.ends_at],
      );
      if (clock.ended) {
        throw new ConflictError({ message: "O grupo já foi encerrado." });
      }

      const result = await client.query(
        `DELETE FROM check_in_reactions r
         USING check_ins ci, check_in_cycles c
         WHERE r.check_in_id = ci.id
           AND ci.cycle_id = c.id
           AND r.check_in_id = $1
           AND c.group_id = $2
           AND r.group_member_id = $3
           AND r.kind = $4`,
        [checkInId, groupId, current.membership.id, kind],
      );

      if (!result.rowCount) {
        throw new NotFoundError({ message: "Reação não encontrada." });
      }

      return { ok: true };
    },
  );
}

export function addComment(
  actor: AuthenticatedActor,
  groupId: string,
  checkInId: string,
  input: z.infer<typeof createCommentSchema>,
) {
  return withCurrentGroup(
    actor,
    groupId,
    "read",
    async (client, current, group) => {
      assertCan(current, "read:mural", { groupId });
      if (group.status !== "active") {
        throw new ConflictError({ message: "O grupo não está ativo." });
      }

      const ctx = await loadCheckInAccessContext(
        client,
        groupId,
        checkInId,
        current.membership.id,
        "FOR UPDATE OF ci",
      );
      if (ctx.now.getTime() >= group.ends_at.getTime()) {
        throw new ConflictError({ message: "O grupo já foi encerrado." });
      }

      let isHelpReply = false;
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
        isHelpReply = entry.status === "stuck" && entry.requested_help;
      } else {
        assertCan(current, "read:peer_checkin", {
          groupId,
          ownerMemberId: ctx.ownerMemberId,
          cyclePhase: ctx.phase,
          viewerSubmittedCheckIn: ctx.viewerSubmitted,
        });
      }

      const {
        rows: [counts],
      } = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM check_in_comments WHERE check_in_id = $1`,
        [ctx.checkInId],
      );
      if (counts.count >= MAX_COMMENTS_PER_CHECK_IN) {
        throw new ConflictError({
          message: "Este check-in atingiu o limite de comentários.",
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
           check_in_id, check_in_entry_id, group_member_id, is_help_reply, body, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, check_in_id, check_in_entry_id, group_member_id, body, created_at`,
        [
          ctx.checkInId,
          input.check_in_entry_id ?? null,
          current.membership.id,
          isHelpReply,
          input.body,
          ctx.now,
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
    },
  );
}
