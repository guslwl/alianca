import type { MigrationBuilder } from "node-pg-migrate";
export async function up(pgm: MigrationBuilder) {
  pgm.sql(`CREATE TABLE deletion_requests(
 user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 requested_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
 )`);
}
