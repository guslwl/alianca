import type { MigrationBuilder } from "node-pg-migrate";

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    ALTER TABLE notification_outbox
      ADD COLUMN cycle_id UUID,
      ADD COLUMN recipient_member_id UUID;
  `);
}
