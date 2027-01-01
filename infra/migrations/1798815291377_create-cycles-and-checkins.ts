import type { ColumnDefinitions, MigrationBuilder } from "node-pg-migrate";

export const shorthands: ColumnDefinitions | undefined = undefined;

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    CREATE TABLE check_in_cycles (
      id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      group_id             UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      cycle_number         INTEGER NOT NULL CHECK (cycle_number >= 1),
      opens_at             TIMESTAMPTZ NOT NULL,
      closes_at            TIMESTAMPTZ NOT NULL,
      grace_ends_at        TIMESTAMPTZ NOT NULL,
      closed_processed_at  TIMESTAMPTZ,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (group_id, cycle_number),
      CHECK (opens_at < closes_at AND closes_at < grace_ends_at)
    );

    ALTER TABLE goal_milestones
      ADD CONSTRAINT fk_milestone_cycle
      FOREIGN KEY (completed_in_cycle_id) REFERENCES check_in_cycles(id) ON DELETE SET NULL;

    CREATE INDEX idx_cycles_open_close ON check_in_cycles (group_id, cycle_number DESC);
    CREATE INDEX idx_cycles_unclosed ON check_in_cycles (grace_ends_at) WHERE closed_processed_at IS NULL;

    CREATE TABLE check_ins (
      id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      cycle_id            UUID NOT NULL REFERENCES check_in_cycles(id) ON DELETE CASCADE,
      group_member_id     UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
      submitted_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      submitted_in_grace  BOOLEAN NOT NULL DEFAULT FALSE,
      edited_at           TIMESTAMPTZ,
      UNIQUE (cycle_id, group_member_id)
    );

    CREATE TABLE check_in_entries (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      check_in_id     UUID NOT NULL REFERENCES check_ins(id) ON DELETE CASCADE,
      goal_id         UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
      status          TEXT NOT NULL CHECK (status IN ('on_track', 'stuck', 'breather', 'completed')),
      reported_value  NUMERIC(12,2),
      past_14_days    TEXT,
      next_14_days    TEXT,
      requested_help  BOOLEAN NOT NULL DEFAULT FALSE,
      UNIQUE (check_in_id, goal_id),
      CHECK (NOT requested_help OR status = 'stuck')
    );

    CREATE INDEX idx_check_in_entries_check_in_id ON check_in_entries (check_in_id);
    CREATE INDEX idx_check_in_entries_goal_id ON check_in_entries (goal_id);

    CREATE TABLE check_in_reactions (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      check_in_id      UUID NOT NULL REFERENCES check_ins(id) ON DELETE CASCADE,
      group_member_id  UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
      kind             TEXT NOT NULL CHECK (kind IN ('apoio', 'forca', 'olho')),
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (check_in_id, group_member_id, kind)
    );

    CREATE INDEX idx_check_in_reactions_checkin ON check_in_reactions (check_in_id);

    CREATE TABLE check_in_comments (
      id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      check_in_id        UUID NOT NULL REFERENCES check_ins(id) ON DELETE CASCADE,
      check_in_entry_id  UUID REFERENCES check_in_entries(id) ON DELETE CASCADE,
      group_member_id    UUID NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
      body               TEXT NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 600),
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX idx_comments_checkin ON check_in_comments (check_in_id, created_at);
    CREATE INDEX idx_comments_entry ON check_in_comments (check_in_entry_id, created_at)
      WHERE check_in_entry_id IS NOT NULL;
  `);
}
