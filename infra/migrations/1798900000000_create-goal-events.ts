import type { MigrationBuilder } from "node-pg-migrate";

export async function up(pgm: MigrationBuilder) {
  pgm.sql(`
 CREATE TABLE goal_events (
   id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
   goal_id UUID NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
   cycle_number INTEGER NOT NULL CHECK(cycle_number>0),
   title TEXT NOT NULL,
   field TEXT NOT NULL CHECK(field IN ('title','unit','deadline','archive')),
   previous_value TEXT,
   new_value TEXT,
   created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
 );
 CREATE INDEX goal_events_history ON goal_events(goal_id,created_at DESC);
 `);
}
