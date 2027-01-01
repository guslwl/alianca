import type { QueryExecutor } from "@/infra/database";
import { ConflictError, NotFoundError } from "@/infra/errors";
import {
  assertCan,
  type AuthenticatedActor,
  type CyclePhase,
} from "@/models/authorization";
import { withCurrentGroup } from "@/models/group";
import { firstWindowCandidatesSQL } from "@/models/group-calendar";

export interface CycleRow {
  id: string;
  group_id: string;
  cycle_number: number;
  opens_at: Date;
  closes_at: Date;
  grace_ends_at: Date;
  closed_processed_at: Date | null;
}

interface CurrentCycleContext {
  cycle: CycleRow;
  phase: CyclePhase;
  viewerSubmitted: boolean;
  now: Date;
}

const cycleColumns =
  "id, group_id, cycle_number, opens_at, closes_at, grace_ends_at, closed_processed_at";

export function getCyclePhase(
  cycle: Pick<CycleRow, "opens_at" | "closes_at" | "grace_ends_at">,
  now: Date = new Date(),
): CyclePhase {
  const current = now.getTime();
  if (current < cycle.opens_at.getTime()) return "scheduled";
  if (current < cycle.closes_at.getTime()) return "open";
  if (current < cycle.grace_ends_at.getTime()) return "grace";
  return "closed";
}

export async function createFirstCycle(
  client: QueryExecutor,
  groupId: string,
): Promise<CycleRow> {
  const {
    rows: [cycle],
  } = await client.query<CycleRow>(
    `WITH candidate AS (
       SELECT w.opens_at, w.closes_at, w.grace_ends_at
       FROM groups g
       CROSS JOIN LATERAL (${firstWindowCandidatesSQL}) w
       WHERE g.id = $1
       ORDER BY w.day ASC
       LIMIT 1
     )
     INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
     SELECT $1, 1, opens_at, closes_at, grace_ends_at
     FROM candidate
     RETURNING ${cycleColumns}`,
    [groupId],
  );

  if (!cycle) {
    throw new ConflictError({
      message: "Não há tempo para um check-in antes do encerramento.",
    });
  }

  return cycle;
}

export async function scheduleNextCycle(
  client: QueryExecutor,
  groupId: string,
): Promise<CycleRow | null> {
  const {
    rows: [cycle],
  } = await client.query<CycleRow>(
    `WITH latest AS (
       SELECT c.cycle_number, c.opens_at, c.grace_ends_at,
              g.timezone, g.window_start_hour, g.ends_at
       FROM check_in_cycles c
       JOIN groups g ON g.id = c.group_id
       WHERE c.group_id = $1
         AND g.status = 'active'
         AND g.ends_at > statement_timestamp()
       ORDER BY c.cycle_number DESC
       LIMIT 1
     ),
     next_window AS (
       SELECT
         cycle_number + 1 AS next_cycle_number,
         ((opens_at AT TIME ZONE timezone)::date + 14) AS next_day,
         timezone,
         window_start_hour,
         ends_at
       FROM latest
       WHERE grace_ends_at <= statement_timestamp()
     ),
     bounds AS (
       SELECT
         next_cycle_number,
         (next_day + make_time(window_start_hour, 0, 0)) AT TIME ZONE timezone AS opens_at,
         (next_day + 3)::timestamp AT TIME ZONE timezone AS closes_at,
         (next_day + 4)::timestamp AT TIME ZONE timezone AS grace_ends_at,
         ends_at
       FROM next_window
     )
     INSERT INTO check_in_cycles (group_id, cycle_number, opens_at, closes_at, grace_ends_at)
     SELECT $1, next_cycle_number, opens_at, closes_at, grace_ends_at
     FROM bounds
     WHERE grace_ends_at <= ends_at - interval '48 hours'
       AND EXISTS (
         SELECT 1 FROM group_members
         WHERE group_id = $1 AND status IN ('active', 'preparing')
       )
     ON CONFLICT (group_id, cycle_number) DO NOTHING
     RETURNING ${cycleColumns}`,
    [groupId],
  );

  return cycle ?? null;
}

// Prioritizes any currently active (open or grace) cycle over future scheduled
// cycles so pre-scheduled cycles never bypass the BeReal veil.
export async function getCurrentCycleContext(
  client: QueryExecutor,
  groupId: string,
  viewerMemberId: string,
): Promise<CurrentCycleContext | null> {
  const {
    rows: [row],
  } = await client.query<CycleRow & { now: Date; viewer_submitted: boolean }>(
    `SELECT
       c.id, c.group_id, c.cycle_number, c.opens_at, c.closes_at,
       c.grace_ends_at, c.closed_processed_at,
       statement_timestamp() AS now,
       EXISTS (
         SELECT 1 FROM check_ins ci
         WHERE ci.cycle_id = c.id AND ci.group_member_id = $2
       ) AS viewer_submitted
     FROM check_in_cycles c
     WHERE c.group_id = $1
     ORDER BY (c.opens_at <= statement_timestamp() AND statement_timestamp() < c.grace_ends_at) DESC,
              c.cycle_number DESC
     LIMIT 1`,
    [groupId, viewerMemberId],
  );

  if (!row) return null;

  const { now, viewer_submitted, ...cycle } = row;
  return {
    cycle,
    phase: getCyclePhase(cycle, now),
    viewerSubmitted: viewer_submitted,
    now,
  };
}

export async function getCycleForGroup(
  client: QueryExecutor,
  groupId: string,
  cycleId: string,
  options: { forShare?: boolean } = {},
): Promise<{ cycle: CycleRow; phase: CyclePhase; now: Date }> {
  const lock = options.forShare ? "FOR SHARE" : "";
  const {
    rows: [row],
  } = await client.query<CycleRow & { now: Date }>(
    `SELECT ${cycleColumns}, clock_timestamp() AS now
     FROM check_in_cycles
     WHERE id = $1 AND group_id = $2
     ${lock}`,
    [cycleId, groupId],
  );

  if (!row) {
    throw new NotFoundError({ message: "Ciclo de check-in não encontrado." });
  }

  const { now, ...cycle } = row;
  return {
    cycle,
    phase: getCyclePhase(cycle, now),
    now,
  };
}

export function listGroupCycles(actor: AuthenticatedActor, groupId: string) {
  return withCurrentGroup(actor, groupId, "read", async (client, current) => {
    assertCan(current, "read:mural", { groupId });
    const { rows } = await client.query<
      CycleRow & { now: Date; viewer_submitted: boolean }
    >(
      `SELECT
         c.id, c.group_id, c.cycle_number, c.opens_at, c.closes_at,
         c.grace_ends_at, c.closed_processed_at,
         statement_timestamp() AS now,
         EXISTS (
           SELECT 1 FROM check_ins ci
           WHERE ci.cycle_id = c.id AND ci.group_member_id = $2
         ) AS viewer_submitted
       FROM check_in_cycles c
       WHERE c.group_id = $1
       ORDER BY c.cycle_number DESC`,
      [groupId, current.membership.id],
    );

    return {
      cycles: rows.map(({ now, viewer_submitted, ...cycle }) => ({
        ...cycle,
        phase: getCyclePhase(cycle, now),
        viewer_submitted,
      })),
    };
  });
}
