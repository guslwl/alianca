import type { ColumnDefinitions, MigrationBuilder } from "node-pg-migrate";

export const shorthands: ColumnDefinitions | undefined = undefined;

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    CREATE TABLE groups (
      id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name                   TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 60),
      status                 TEXT NOT NULL DEFAULT 'draft'
                               CHECK (status IN ('draft', 'active', 'completed', 'canceled')),
      invite_code            TEXT NOT NULL UNIQUE,
      timezone               TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
      window_start_dow       SMALLINT NOT NULL DEFAULT 5 CHECK (window_start_dow BETWEEN 0 AND 6),
      window_start_hour      SMALLINT NOT NULL DEFAULT 18 CHECK (window_start_hour BETWEEN 0 AND 23),
      ends_at                TIMESTAMPTZ NOT NULL,
      started_at             TIMESTAMPTZ,
      created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE group_members (
      id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      group_id                    UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role                        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
      status                      TEXT NOT NULL DEFAULT 'preparing'
                                    CHECK (status IN ('preparing', 'active', 'left', 'archived')),
      terms_accepted_at           TIMESTAMPTZ,
      first_eligible_cycle_number INTEGER CHECK (first_eligible_cycle_number >= 1),
      activated_at                TIMESTAMPTZ,

      letter_content              TEXT,
      letter_sealed_at            TIMESTAMPTZ,
      hope_note                   TEXT,
      joined_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      left_at                     TIMESTAMPTZ,
      CHECK (status <> 'active' OR (terms_accepted_at IS NOT NULL AND letter_sealed_at IS NOT NULL AND activated_at IS NOT NULL)),
      CHECK (letter_sealed_at IS NULL OR char_length(trim(COALESCE(letter_content, ''))) >= 20)
    );

    CREATE UNIQUE INDEX uq_user_one_active_group
      ON group_members (user_id)
      WHERE status IN ('preparing', 'active');

    CREATE UNIQUE INDEX uq_group_single_owner
      ON group_members (group_id)
      WHERE role = 'owner' AND status IN ('preparing', 'active');

    CREATE INDEX idx_group_members_group_status ON group_members (group_id, status);

    CREATE TABLE goals (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      group_member_id   UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
      is_anchor         BOOLEAN NOT NULL DEFAULT FALSE,
      status            TEXT NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active', 'completed', 'archived')),
      title             TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 140),
      measurement_type  TEXT NOT NULL CHECK (measurement_type IN ('numeric', 'milestones')),
      direction         TEXT CHECK (direction IN ('increase', 'decrease')),
      baseline_value    NUMERIC(12,2),
      target_value      NUMERIC(12,2),
      current_value     NUMERIC(12,2),
      unit              TEXT,
      deadline_at       TIMESTAMPTZ NOT NULL,
      why_context       TEXT,
      why_is_public     BOOLEAN NOT NULL DEFAULT FALSE,
      private_notes     TEXT,
      passes_remaining  SMALLINT NOT NULL DEFAULT 3 CHECK (passes_remaining BETWEEN 0 AND 3),
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at      TIMESTAMPTZ,
      archived_at       TIMESTAMPTZ,

      CHECK (NOT (is_anchor = TRUE AND status = 'archived')),

      CHECK (
        measurement_type <> 'numeric' OR (
          direction IS NOT NULL AND
          baseline_value IS NOT NULL AND
          target_value IS NOT NULL AND
          current_value IS NOT NULL AND
          unit IS NOT NULL AND
          ((direction = 'increase' AND target_value > baseline_value) OR
           (direction = 'decrease' AND target_value < baseline_value))
        )
      )
    );

    CREATE UNIQUE INDEX uq_member_single_active_anchor
      ON goals (group_member_id)
      WHERE is_anchor = TRUE AND status = 'active';

    CREATE INDEX idx_goals_member_status ON goals (group_member_id, status);

    CREATE TABLE goal_milestones (
      id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      goal_id                UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
      title                  TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 140),
      position               SMALLINT NOT NULL CHECK (position >= 0),
      completed_at           TIMESTAMPTZ,
      completed_in_cycle_id  UUID,
      created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (goal_id, position) DEFERRABLE INITIALLY DEFERRED
    );
  `);
}
