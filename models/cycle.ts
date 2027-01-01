import type { QueryExecutor } from "@/infra/database";
import { ConflictError, NotFoundError } from "@/infra/errors";
import {
  assertCan,
  type AuthenticatedActor,
  type CyclePhase,
} from "@/models/authorization";
import { withCurrentGroup } from "@/models/group";

export interface CycleRow {
  id: string;
  group_id: string;
  cycle_number: number;
  opens_at: Date;
  closes_at: Date;
  grace_ends_at: Date;
  closed_processed_at: Date | null;
}

export interface CycleOutput extends CycleRow {
  phase: CyclePhase;
}

export interface CurrentCycleContext {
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
       SELECT
         day,
         (day + make_time(g.window_start_hour, 0, 0)) AT TIME ZONE g.timezone AS opens_at,
         (day + 3)::timestamp AT TIME ZONE g.timezone AS closes_at,
         (day + 4)::timestamp AT TIME ZONE g.timezone AS grace_ends_at
       FROM groups g
       CROSS JOIN generate_series(0, 7) AS days(n)
       CROSS JOIN LATERAL (
         SELECT (g.started_at AT TIME ZONE g.timezone)::date + n AS day
       ) d
       WHERE g.id = $1
         AND extract(dow FROM day) = g.window_start_dow
         AND ((day + make_time(g.window_start_hour, 0, 0)) AT TIME ZONE g.timezone) >= g.started_at
         AND ((day + 4)::timestamp AT TIME ZONE g.timezone) <= g.ends_at - interval '48 hours'
       ORDER BY day ASC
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
       SELECT c.cycle_number, c.opens_at, g.timezone, g.window_start_hour, g.ends_at
       FROM check_in_cycles c
       JOIN groups g ON g.id = c.group_id
       WHERE c.group_id = $1 AND g.status = 'active'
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
     ORDER BY c.cycle_number DESC
     LIMIT 1`,
    [groupId, viewerMemberId],
  );

  if (!row) return null;

  const cycle: CycleRow = {
    id: row.id,
    group_id: row.group_id,
    cycle_number: row.cycle_number,
    opens_at: row.opens_at,
    closes_at: row.closes_at,
    grace_ends_at: row.grace_ends_at,
    closed_processed_at: row.closed_processed_at,
  };

  return {
    cycle,
    phase: getCyclePhase(cycle, row.now),
    viewerSubmitted: row.viewer_submitted,
    now: row.now,
  };
}

export async function getCycleForGroup(
  client: QueryExecutor,
  groupId: string,
  cycleId: string,
): Promise<{ cycle: CycleRow; phase: CyclePhase; now: Date }> {
  const {
    rows: [row],
  } = await client.query<CycleRow & { now: Date }>(
    `SELECT ${cycleColumns}, statement_timestamp() AS now
     FROM check_in_cycles
     WHERE id = $1 AND group_id = $2`,
    [cycleId, groupId],
  );

  if (!row) {
    throw new NotFoundError({ message: "Ciclo de check-in não encontrado." });
  }

  const cycle: CycleRow = {
    id: row.id,
    group_id: row.group_id,
    cycle_number: row.cycle_number,
    opens_at: row.opens_at,
    closes_at: row.closes_at,
    grace_ends_at: row.grace_ends_at,
    closed_processed_at: row.closed_processed_at,
  };

  return {
    cycle,
    phase: getCyclePhase(cycle, row.now),
    now: row.now,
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

    const cycles = rows.map((row) => {
      const cycle: CycleRow = {
        id: row.id,
        group_id: row.group_id,
        cycle_number: row.cycle_number,
        opens_at: row.opens_at,
        closes_at: row.closes_at,
        grace_ends_at: row.grace_ends_at,
        closed_processed_at: row.closed_processed_at,
      };
      return {
        ...cycle,
        phase: getCyclePhase(cycle, row.now),
        viewer_submitted: row.viewer_submitted,
      };
    });

    return { cycles };
  });
}
