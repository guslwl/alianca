import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import database, { type QueryExecutor } from "@/infra/database";
import {
  EmailDeliveryError,
  renderOutboxEmail,
  sendEmail,
  type OutboxEventType,
  type OutboxPayloadMap,
} from "@/infra/email";
import { getAuthEnv } from "@/infra/env";

const DEFAULT_BATCH_SIZE = 25;
export const DEFAULT_BUDGET_MS = 20_000;
const MAX_ATTEMPTS = 5;
const DEDUPE_KEY_PATTERN = /^[\x21-\x7E]{1,256}$/;

export type OutboxInsertItem = {
  [K in OutboxEventType]: {
    dedupeKey: string;
    toEmail: string;
    eventType: K;
    cycleId: string;
    recipientMemberId: string;
    payload: OutboxPayloadMap[K];
  };
}[OutboxEventType];

interface ClaimedOutboxRow {
  id: string;
  dedupe_key: string;
  to_email: string;
  event_type: OutboxEventType;
  cycle_id: string | null;
  recipient_member_id: string | null;
  payload: OutboxPayloadMap[OutboxEventType];
  attempts: number;
}

export interface DispatchOutboxOptions {
  deadlineMs?: number;
  onlyIds?: string[];
}

export interface DispatchOutboxResult {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
}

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

function sanitizeErrorMessage(error: unknown): string {
  if (error instanceof EmailDeliveryError) {
    return `EmailDeliveryError: ${error.reason}`;
  }
  if (error instanceof Error) {
    const safeName = /^[A-Za-z0-9_]{1,80}$/.test(error.name)
      ? error.name
      : "Error";
    return `${safeName}: Outbox dispatch failed`;
  }
  return "UnknownError: Outbox dispatch failed";
}

function isRetryableError(error: unknown): boolean {
  return error instanceof EmailDeliveryError && error.retryable;
}

function isExpiredBeforeSend(
  eventType: OutboxEventType,
  payload: OutboxPayloadMap[OutboxEventType],
  nowMs: number,
): boolean {
  if (eventType === "cycle_open" && "closes_at" in payload) {
    return nowMs >= Date.parse(payload.closes_at);
  }
  if (eventType === "cycle_grace" && "grace_ends_at" in payload) {
    return nowMs >= Date.parse(payload.grace_ends_at);
  }
  return false;
}

async function getSuppressionReason(
  client: QueryExecutor,
  row: ClaimedOutboxRow,
  nowMs: number,
): Promise<string | null> {
  if (isExpiredBeforeSend(row.event_type, row.payload, nowMs)) {
    return "expired_before_send";
  }

  const {
    rows: [recipient],
  } = await client.query<{ submitted: boolean }>(
    `SELECT $4::boolean AND EXISTS (
       SELECT 1 FROM check_ins ci
       WHERE ci.cycle_id = c.id AND ci.group_member_id = m.id
     ) AS submitted
     FROM check_in_cycles c
     JOIN groups g ON g.id = c.group_id
     JOIN group_members m ON m.group_id = g.id
     JOIN users u ON u.id = m.user_id
     WHERE c.id = $1 AND m.id = $2 AND lower(trim(u.email)) = $3
       AND g.status = 'active' AND g.ends_at > statement_timestamp()
       AND m.status = 'active'`,
    [
      row.cycle_id,
      row.recipient_member_id,
      row.to_email,
      row.event_type === "cycle_grace",
    ],
  );
  if (!recipient) return "recipient_ineligible_before_send";
  return recipient.submitted ? "check_in_submitted_before_send" : null;
}

export async function enqueueOutboxItems(
  client: QueryExecutor,
  items: OutboxInsertItem[],
): Promise<string[]> {
  if (items.length === 0) return [];

  const sorted = [...items].sort((a, b) =>
    a.dedupeKey < b.dedupeKey ? -1 : a.dedupeKey > b.dedupeKey ? 1 : 0,
  );
  const dedupeKeys: string[] = [];
  const toEmails: string[] = [];
  const eventTypes: string[] = [];
  const cycleIds: string[] = [];
  const recipientMemberIds: string[] = [];
  const payloads: string[] = [];

  for (const item of sorted) {
    if (!DEDUPE_KEY_PATTERN.test(item.dedupeKey)) {
      throw new Error("Invalid outbox dedupeKey.");
    }
    dedupeKeys.push(item.dedupeKey);
    toEmails.push(item.toEmail.trim().toLowerCase());
    eventTypes.push(item.eventType);
    cycleIds.push(item.cycleId);
    recipientMemberIds.push(item.recipientMemberId);
    payloads.push(JSON.stringify(item.payload));
  }

  const { rows } = await client.query<{ id: string }>({
    text: `INSERT INTO notification_outbox
             (dedupe_key, to_email, event_type, payload, cycle_id, recipient_member_id)
           SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::jsonb[], $5::uuid[], $6::uuid[])
           ON CONFLICT (dedupe_key) DO NOTHING
           RETURNING id`,
    values: [
      dedupeKeys,
      toEmails,
      eventTypes,
      payloads,
      cycleIds,
      recipientMemberIds,
    ],
  });

  return rows.map((row) => row.id);
}

async function claimBatch(
  client: QueryExecutor,
  ownerId: string,
  onlyIds?: string[],
): Promise<{ rows: ClaimedOutboxRow[]; poisonFailed: number }> {
  const filterByIds = onlyIds !== undefined;

  const poisonResult = await client.query({
    text: `UPDATE notification_outbox
           SET status = 'failed',
               lock_owner = NULL,
               locked_until = NULL,
               last_error = 'max_attempts_exceeded'
           WHERE status = 'processing'
             AND locked_until <= statement_timestamp()
             AND attempts >= $1
             ${filterByIds ? "AND id = ANY($2::uuid[])" : ""}`,
    values: filterByIds ? [MAX_ATTEMPTS, onlyIds] : [MAX_ATTEMPTS],
  });

  const { rows } = await client.query<ClaimedOutboxRow>({
    text: `WITH candidates AS (
             SELECT id
             FROM notification_outbox
             WHERE (
               (status = 'pending' AND next_retry_at <= statement_timestamp())
               OR (status = 'processing' AND locked_until <= statement_timestamp() AND attempts < $2)
             )
             ${filterByIds ? "AND id = ANY($4::uuid[])" : ""}
             ORDER BY next_retry_at ASC, created_at ASC, id ASC
             LIMIT $1
             FOR UPDATE SKIP LOCKED
           )
           UPDATE notification_outbox o
           SET status = 'processing',
               lock_owner = $3::uuid,
               locked_until = statement_timestamp() + interval '2 minutes',
               attempts = o.attempts + 1
           FROM candidates
           WHERE o.id = candidates.id
           RETURNING o.id, o.dedupe_key, o.to_email, o.event_type, o.payload, o.attempts,
                     o.cycle_id, o.recipient_member_id`,
    values: filterByIds
      ? [DEFAULT_BATCH_SIZE, MAX_ATTEMPTS, ownerId, onlyIds]
      : [DEFAULT_BATCH_SIZE, MAX_ATTEMPTS, ownerId],
  });

  return { rows, poisonFailed: poisonResult.rowCount ?? 0 };
}

export async function dispatchOutbox(
  options: DispatchOutboxOptions = {},
): Promise<DispatchOutboxResult> {
  const deadlineMs = options.deadlineMs ?? Date.now() + DEFAULT_BUDGET_MS;
  const onlyIds = options.onlyIds;

  const result: DispatchOutboxResult = {
    claimed: 0,
    sent: 0,
    retried: 0,
    failed: 0,
  };

  if (onlyIds !== undefined && onlyIds.length === 0) {
    return result;
  }

  const { origin } = getAuthEnv();
  const ownerId = randomUUID();
  let client: Client | undefined;

  const ensureClient = async (): Promise<Client> => {
    if (!client) {
      const nextClient = await database.getNewClient();
      nextClient.on("error", (error: unknown) => {
        logSafeError("Outbox database client error", error);
        if (client === nextClient) {
          client = undefined;
        }
        void nextClient.end().catch(() => {});
      });
      client = nextClient;
    }
    return client;
  };

  const resetClient = async (): Promise<void> => {
    const active = client;
    client = undefined;
    if (!active) return;
    await active.end().catch(() => {});
  };

  const releaseRows = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    try {
      const db = await ensureClient();
      await db.query({
        text: `UPDATE notification_outbox
               SET status = 'pending',
                   lock_owner = NULL,
                   locked_until = NULL,
                   attempts = GREATEST(0, attempts - 1)
               WHERE id = ANY($1::uuid[])
                 AND status = 'processing'
                 AND lock_owner = $2::uuid`,
        values: [ids, ownerId],
      });
    } catch (error) {
      logSafeError("Failed to release unprocessed outbox rows", error);
      await resetClient();
    }
  };

  let stopDispatch = false;

  try {
    while (!stopDispatch && Date.now() < deadlineMs) {
      const { rows: batch, poisonFailed } = await claimBatch(
        await ensureClient(),
        ownerId,
        onlyIds,
      );
      result.failed += poisonFailed;
      if (batch.length === 0) break;
      result.claimed += batch.length;

      let unprocessedIndex = 0;

      try {
        for (let i = 0; i < batch.length; i += 1) {
          const nowMs = Date.now();
          if (nowMs >= deadlineMs) {
            stopDispatch = true;
            break;
          }

          const row = batch[i];
          const suppressionReason = await getSuppressionReason(
            await ensureClient(),
            row,
            nowMs,
          );
          unprocessedIndex = i + 1;
          if (suppressionReason) {
            try {
              const db = await ensureClient();
              await db.query({
                text: `UPDATE notification_outbox
                       SET status = 'failed',
                           lock_owner = NULL,
                           locked_until = NULL,
                           last_error = $3
                       WHERE id = $1::uuid
                         AND status = 'processing'
                         AND lock_owner = $2::uuid`,
                values: [row.id, ownerId, suppressionReason],
              });
              result.failed += 1;
            } catch (dbError) {
              logSafeError("Failed to mark expired outbox row", dbError);
              await resetClient();
            }
            continue;
          }

          let deliveryError: unknown = null;
          let delivered = false;

          try {
            const rendered = renderOutboxEmail(
              row.event_type,
              row.payload,
              origin,
            );
            await sendEmail({
              to: row.to_email,
              ...rendered,
              idempotencyKey: row.dedupe_key,
            });
            delivered = true;
          } catch (error) {
            deliveryError = error;
          }

          if (delivered) {
            try {
              const db = await ensureClient();
              await db.query({
                text: `UPDATE notification_outbox
                       SET status = 'sent',
                           sent_at = statement_timestamp(),
                           lock_owner = NULL,
                           locked_until = NULL,
                           last_error = NULL
                       WHERE id = $1::uuid
                         AND status = 'processing'
                         AND lock_owner = $2::uuid`,
                values: [row.id, ownerId],
              });
              result.sent += 1;
            } catch (dbError) {
              logSafeError(
                "Failed to persist sent status for delivered outbox row",
                dbError,
              );
              await resetClient();
            }
            continue;
          }

          const safeError = sanitizeErrorMessage(deliveryError);
          const retryable = isRetryableError(deliveryError);
          let isRateLimited = false;
          let retryAfterSeconds: number | undefined;
          if (
            deliveryError instanceof EmailDeliveryError &&
            deliveryError.reason === "resend_http_429"
          ) {
            isRateLimited = true;
            retryAfterSeconds = deliveryError.retryAfterSeconds;
          }

          try {
            const db = await ensureClient();
            if (!retryable || row.attempts >= MAX_ATTEMPTS) {
              await db.query({
                text: `UPDATE notification_outbox
                       SET status = 'failed',
                           lock_owner = NULL,
                           locked_until = NULL,
                           last_error = $2
                       WHERE id = $1::uuid
                         AND status = 'processing'
                         AND lock_owner = $3::uuid`,
                values: [row.id, safeError, ownerId],
              });
              result.failed += 1;
            } else {
              const delaySeconds =
                retryAfterSeconds ?? Math.min(60, 2 ** row.attempts) * 60;
              await db.query({
                text: `UPDATE notification_outbox
                       SET status = 'pending',
                           lock_owner = NULL,
                           locked_until = NULL,
                           next_retry_at = statement_timestamp() + make_interval(secs => $2),
                           last_error = $3
                       WHERE id = $1::uuid
                         AND status = 'processing'
                         AND lock_owner = $4::uuid`,
                values: [row.id, delaySeconds, safeError, ownerId],
              });
              result.retried += 1;
            }
          } catch (dbError) {
            logSafeError(
              "Failed to persist failure status for outbox row",
              dbError,
            );
            await resetClient();
          }

          if (isRateLimited) {
            stopDispatch = true;
            break;
          }
        }
      } finally {
        if (unprocessedIndex < batch.length) {
          await releaseRows(batch.slice(unprocessedIndex).map((row) => row.id));
        }
      }

      if (onlyIds !== undefined) break;
    }
  } finally {
    await resetClient();
  }

  return result;
}
