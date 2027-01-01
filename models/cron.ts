import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import database, { type QueryExecutor } from "@/infra/database";
import { scheduleNextCycle } from "@/models/cycle";
import { closeExpiredGroups } from "@/models/group-expiry";
import {
  DEFAULT_BUDGET_MS,
  dispatchOutbox,
  enqueueOutboxItems,
  type DispatchOutboxResult,
  type OutboxInsertItem,
} from "@/models/outbox";

const CRON_LOCK_NAME = "cron_tick";
const MAX_CYCLES_PER_TICK = 100;
const PHASE_B_RESERVE_MS = 10_000;
const STALE_CLOSURE_WINDOW_MS = 48 * 60 * 60 * 1000;

interface UnclosedCycleRow {
  id: string;
  group_id: string;
}

interface LockedGroupRow {
  id: string;
  name: string;
  status: "draft" | "active" | "completed" | "canceled";
  timezone: string;
  ends_at: Date;
}

interface LockedCycleRow {
  id: string;
  cycle_number: number;
  grace_ends_at: Date;
  now: Date;
}

interface ActiveMemberClosureRow {
  id: string;
  user_id: string;
  email: string;
  name: string | null;
  first_eligible_cycle_number: number | null;
  submitted: boolean;
}

export type CronTickResult =
  | {
      ok: true;
      skipped: true;
    }
  | {
      ok: true;
      skipped: false;
      enqueued: {
        cycle_open: number;
        cycle_grace: number;
        cycle_missed_digest: number;
        cycle_zero_submissions: number;
      };
      cycles_closed: number;
      cycles_scheduled: number;
      cleaned: {
        sessions: number;
        magic_links: number;
        rate_limits: number;
      };
      outbox: DispatchOutboxResult;
    };

function logSafeError(context: string, error: unknown): void {
  const name = error instanceof Error ? error.name : "UnknownError";
  const code =
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : undefined;
  console.error(context, { name, code });
}

async function acquireLease(
  client: QueryExecutor,
  ownerId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ owner_id: string }>({
    text: `INSERT INTO cron_locks (lock_name, owner_id, locked_until)
           VALUES ($1, $2::uuid, statement_timestamp() + interval '4 minutes')
           ON CONFLICT (lock_name) DO UPDATE
           SET owner_id = EXCLUDED.owner_id,
               locked_until = EXCLUDED.locked_until
           WHERE cron_locks.locked_until <= statement_timestamp()
           RETURNING owner_id`,
    values: [CRON_LOCK_NAME, ownerId],
  });
  return rows.length === 1;
}

async function releaseLease(ownerId: string): Promise<void> {
  await database
    .query({
      text: `DELETE FROM cron_locks WHERE lock_name = $1 AND owner_id = $2::uuid`,
      values: [CRON_LOCK_NAME, ownerId],
    })
    .catch((error: unknown) => {
      logSafeError("Failed to release cron lease", error);
    });
}

async function enqueueCycleOpenNotifications(
  client: QueryExecutor,
): Promise<number> {
  const result = await client.query(
    `INSERT INTO notification_outbox (dedupe_key, to_email, event_type, cycle_id, recipient_member_id, payload)
     SELECT
       'open:' || c.id || ':' || u.id,
       lower(trim(u.email)),
       'cycle_open',
       c.id,
       m.id,
       jsonb_build_object(
         'group_name', g.name,
         'cycle_number', c.cycle_number,
         'closes_at', c.closes_at,
         'timezone', g.timezone
       )
     FROM check_in_cycles c
     JOIN groups g ON g.id = c.group_id
     JOIN group_members m ON m.group_id = g.id
     JOIN users u ON u.id = m.user_id
     WHERE g.status = 'active'
       AND g.ends_at > statement_timestamp()
       AND c.opens_at <= statement_timestamp()
       AND statement_timestamp() < c.closes_at
       AND c.closed_processed_at IS NULL
       AND m.status = 'active'
       AND m.first_eligible_cycle_number IS NOT NULL
       AND m.first_eligible_cycle_number <= c.cycle_number
     ON CONFLICT (dedupe_key) DO NOTHING`,
  );
  return result.rowCount ?? 0;
}

async function enqueueCycleGraceNotifications(
  client: QueryExecutor,
): Promise<number> {
  const result = await client.query(
    `INSERT INTO notification_outbox (dedupe_key, to_email, event_type, cycle_id, recipient_member_id, payload)
     SELECT
       'grace:' || c.id || ':' || u.id,
       lower(trim(u.email)),
       'cycle_grace',
       c.id,
       m.id,
       jsonb_build_object(
         'group_name', g.name,
         'cycle_number', c.cycle_number,
         'grace_ends_at', c.grace_ends_at,
         'timezone', g.timezone
       )
     FROM check_in_cycles c
     JOIN groups g ON g.id = c.group_id
     JOIN group_members m ON m.group_id = g.id
     JOIN users u ON u.id = m.user_id
     WHERE g.status = 'active'
       AND g.ends_at > statement_timestamp()
       AND c.closes_at <= statement_timestamp()
       AND statement_timestamp() < c.grace_ends_at
       AND c.closed_processed_at IS NULL
       AND m.status = 'active'
       AND m.first_eligible_cycle_number IS NOT NULL
       AND m.first_eligible_cycle_number <= c.cycle_number
       AND NOT EXISTS (
         SELECT 1
         FROM check_ins ci
         WHERE ci.cycle_id = c.id AND ci.group_member_id = m.id
       )
     ON CONFLICT (dedupe_key) DO NOTHING`,
  );
  return result.rowCount ?? 0;
}

async function closeExpiredCycles(
  client: QueryExecutor,
  phaseADeadlineMs: number,
) {
  const { rows: unclosed } = await client.query<UnclosedCycleRow>({
    text: `SELECT id, group_id
           FROM check_in_cycles
           WHERE grace_ends_at <= statement_timestamp()
             AND closed_processed_at IS NULL
           ORDER BY grace_ends_at ASC, id ASC
           LIMIT $1`,
    values: [MAX_CYCLES_PER_TICK],
  });

  let cyclesClosed = 0;
  let cyclesScheduled = 0;
  let missedDigestEnqueued = 0;
  let zeroSubmissionsEnqueued = 0;

  for (const { id: cycleId, group_id: groupId } of unclosed) {
    if (Date.now() >= phaseADeadlineMs) break;

    await database.withTransaction(async (tx) => {
      // Lock group before cycle to match the repository's canonical lock order.
      const {
        rows: [group],
      } = await tx.query<LockedGroupRow>({
        text: `SELECT id, name, status, timezone, ends_at
               FROM groups
               WHERE id = $1::uuid
               FOR SHARE`,
        values: [groupId],
      });
      if (!group) return;

      const {
        rows: [cycle],
      } = await tx.query<LockedCycleRow>({
        text: `SELECT
                 id,
                 cycle_number,
                 grace_ends_at,
                 statement_timestamp() AS now
               FROM check_in_cycles
               WHERE id = $1::uuid
                 AND closed_processed_at IS NULL
                 AND grace_ends_at <= statement_timestamp()
               FOR UPDATE`,
        values: [cycleId],
      });
      if (!cycle) return;

      await tx.query({
        text: `UPDATE check_in_cycles
               SET closed_processed_at = statement_timestamp()
               WHERE id = $1::uuid`,
        values: [cycle.id],
      });
      cyclesClosed += 1;

      if (
        group.status !== "active" ||
        group.ends_at.getTime() <= cycle.now.getTime()
      ) {
        return;
      }

      const nextCycle = await scheduleNextCycle(tx, group.id);
      if (nextCycle) {
        cyclesScheduled += 1;
      }

      // Suppress stale closure emails after extended downtime.
      const closedRecently =
        cycle.now.getTime() - cycle.grace_ends_at.getTime() <=
        STALE_CLOSURE_WINDOW_MS;
      const nextWindowStillFuture =
        !nextCycle || nextCycle.opens_at.getTime() > cycle.now.getTime();
      if (!closedRecently || !nextWindowStillFuture) {
        return;
      }

      const { rows: activeMembers } = await tx.query<ActiveMemberClosureRow>({
        text: `SELECT
                 m.id,
                 m.user_id,
                 u.email,
                 u.name,
                 m.first_eligible_cycle_number,
                 EXISTS (
                   SELECT 1
                   FROM check_ins ci
                   WHERE ci.cycle_id = $1::uuid AND ci.group_member_id = m.id
                 ) AS submitted
               FROM group_members m
               JOIN users u ON u.id = m.user_id
               WHERE m.group_id = $2::uuid AND m.status = 'active'
               ORDER BY m.joined_at ASC, m.id ASC`,
        values: [cycle.id, group.id],
      });

      const eligible = activeMembers.filter(
        (member) =>
          member.first_eligible_cycle_number !== null &&
          member.first_eligible_cycle_number <= cycle.cycle_number,
      );
      if (eligible.length === 0) return;

      // Read after acquiring the cycle lock so submissions that committed
      // while the lock was being acquired are visible.
      const {
        rows: [presence],
      } = await tx.query<{ submitted: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM check_ins WHERE cycle_id = $1) AS submitted",
        [cycle.id],
      );

      if (!presence.submitted) {
        const items: OutboxInsertItem[] = eligible.map((member) => ({
          dedupeKey: `zero:${cycle.id}:${member.user_id}`,
          toEmail: member.email,
          eventType: "cycle_zero_submissions",
          cycleId: cycle.id,
          recipientMemberId: member.id,
          payload: {
            group_name: group.name,
            cycle_number: cycle.cycle_number,
            next_opens_at: nextCycle?.opens_at.toISOString() ?? null,
            timezone: group.timezone,
          },
        }));
        const insertedIds = await enqueueOutboxItems(tx, items);
        zeroSubmissionsEnqueued += insertedIds.length;
        return;
      }

      const missed = eligible.filter((member) => !member.submitted);
      if (missed.length === 0) return;

      const missedIds = new Set(missed.map((member) => member.id));
      const missedNames = missed.map((member) => member.name?.trim() ?? "");
      const recipients = eligible.filter((member) => !missedIds.has(member.id));
      if (recipients.length === 0) return;

      const items: OutboxInsertItem[] = recipients.map((recipient) => ({
        dedupeKey: `missed:${cycle.id}:${recipient.user_id}`,
        toEmail: recipient.email,
        eventType: "cycle_missed_digest",
        cycleId: cycle.id,
        recipientMemberId: recipient.id,
        payload: {
          group_name: group.name,
          cycle_number: cycle.cycle_number,
          missed_names: missedNames,
        },
      }));
      const insertedIds = await enqueueOutboxItems(tx, items);
      missedDigestEnqueued += insertedIds.length;
    });
  }

  return {
    cyclesClosed,
    cyclesScheduled,
    missedDigestEnqueued,
    zeroSubmissionsEnqueued,
  };
}

async function cleanupExpiredAuthRows(client: QueryExecutor) {
  try {
    const {
      rows: [row],
    } = await client.query<{
      sessions: number;
      magic_links: number;
      rate_limits: number;
    }>(
      `WITH s AS (
         DELETE FROM sessions
         WHERE expires_at < statement_timestamp() - interval '7 days'
         RETURNING 1
       ),
       m AS (
         DELETE FROM magic_links
         WHERE expires_at < statement_timestamp() - interval '7 days'
         RETURNING 1
       ),
       r AS (
         DELETE FROM rate_limits
         WHERE reset_at < statement_timestamp() - interval '7 days'
         RETURNING 1
       )
       SELECT
         (SELECT count(*)::int FROM s) AS sessions,
         (SELECT count(*)::int FROM m) AS magic_links,
         (SELECT count(*)::int FROM r) AS rate_limits`,
    );

    return {
      sessions: row?.sessions ?? 0,
      magic_links: row?.magic_links ?? 0,
      rate_limits: row?.rate_limits ?? 0,
    };
  } catch (error) {
    logSafeError("Failed to clean up expired auth rows", error);
    return {
      sessions: 0,
      magic_links: 0,
      rate_limits: 0,
    };
  }
}

export async function runCronTick(): Promise<CronTickResult> {
  const startedAt = Date.now();
  const deadlineMs = startedAt + DEFAULT_BUDGET_MS;
  const phaseADeadlineMs =
    startedAt + Math.max(0, DEFAULT_BUDGET_MS - PHASE_B_RESERVE_MS);
  const ownerId = randomUUID();

  const initialClient = await database.getNewClient();
  let phaseAClient: Client | undefined = initialClient;
  initialClient.on("error", (error: unknown) => {
    logSafeError("Cron Phase A database client error", error);
    if (phaseAClient === initialClient) {
      phaseAClient = undefined;
    }
    void initialClient.end().catch(() => {});
  });
  let acquired = false;

  try {
    acquired = await acquireLease(initialClient, ownerId);
    if (!acquired) {
      return { ok: true, skipped: true };
    }

    await database.withTransaction(closeExpiredGroups);
    const cycleOpen = await enqueueCycleOpenNotifications(initialClient);
    const cycleGrace = await enqueueCycleGraceNotifications(initialClient);
    const closure = await closeExpiredCycles(initialClient, phaseADeadlineMs);
    const cleaned = phaseAClient
      ? await cleanupExpiredAuthRows(phaseAClient)
      : { sessions: 0, magic_links: 0, rate_limits: 0 };

    await phaseAClient?.end().catch(() => {});
    phaseAClient = undefined;

    // Phase B: dispatch pending outbox items outside DB transactions.
    const outbox = await dispatchOutbox({ deadlineMs });

    return {
      ok: true,
      skipped: false,
      enqueued: {
        cycle_open: cycleOpen,
        cycle_grace: cycleGrace,
        cycle_missed_digest: closure.missedDigestEnqueued,
        cycle_zero_submissions: closure.zeroSubmissionsEnqueued,
      },
      cycles_closed: closure.cyclesClosed,
      cycles_scheduled: closure.cyclesScheduled,
      cleaned,
      outbox,
    };
  } finally {
    await phaseAClient?.end().catch(() => {});
    if (acquired) {
      await releaseLease(ownerId);
    }
  }
}
