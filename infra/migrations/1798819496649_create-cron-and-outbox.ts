import type { ColumnDefinitions, MigrationBuilder } from "node-pg-migrate";

export const shorthands: ColumnDefinitions | undefined = undefined;

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    CREATE TABLE cron_locks (
      lock_name     TEXT PRIMARY KEY,
      owner_id      UUID NOT NULL,
      locked_until  TIMESTAMPTZ NOT NULL
    );

    CREATE TABLE notification_outbox (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      dedupe_key     TEXT NOT NULL UNIQUE,
      to_email       TEXT NOT NULL CHECK (to_email = lower(trim(to_email))),
      event_type     TEXT NOT NULL CHECK (event_type IN ('cycle_open', 'cycle_grace', 'cycle_missed_digest', 'cycle_zero_submissions', 'help_request')),
      payload        JSONB NOT NULL,
      status         TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
      attempts       SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      lock_owner     UUID,
      locked_until   TIMESTAMPTZ,
      last_error     TEXT,
      sent_at        TIMESTAMPTZ,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX idx_outbox_pending
      ON notification_outbox (next_retry_at)
      WHERE status = 'pending';

    CREATE INDEX idx_outbox_processing
      ON notification_outbox (locked_until)
      WHERE status = 'processing';
  `);
}
