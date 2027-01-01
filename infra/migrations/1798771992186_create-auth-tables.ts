import type { ColumnDefinitions, MigrationBuilder } from "node-pg-migrate";

export const shorthands: ColumnDefinitions | undefined = undefined;

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    CREATE TABLE users (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email       TEXT NOT NULL UNIQUE CHECK (email = lower(trim(email))),
      name        TEXT CHECK (name IS NULL OR char_length(trim(name)) BETWEEN 1 AND 80),
      timezone    TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE magic_links (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email       TEXT NOT NULL CHECK (email = lower(trim(email))),
      token_hash  TEXT NOT NULL UNIQUE,
      redirect_to TEXT,
      expires_at  TIMESTAMPTZ NOT NULL,
      used_at     TIMESTAMPTZ,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX idx_magic_links_email_created
      ON magic_links (email, created_at DESC);

    CREATE TABLE sessions (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash  TEXT NOT NULL UNIQUE,
      expires_at  TIMESTAMPTZ NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX idx_sessions_user_id ON sessions (user_id);
    CREATE INDEX idx_sessions_expires_at ON sessions (expires_at);

    CREATE TABLE rate_limits (
      key       TEXT PRIMARY KEY,
      count     INTEGER NOT NULL DEFAULT 1,
      reset_at  TIMESTAMPTZ NOT NULL
    );

    CREATE INDEX idx_rate_limits_reset_at ON rate_limits (reset_at);
  `);
}
