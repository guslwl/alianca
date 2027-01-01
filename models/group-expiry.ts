import type { QueryExecutor } from "@/infra/database";

// Inside a transaction. Joining must wait for a concurrent closure, while
// the cron can leave busy groups for its next batch.
export async function closeExpiredGroups(
  client: QueryExecutor,
  userId?: string,
) {
  const { rows } = await client.query<{ id: string }>(
    `UPDATE groups SET status = CASE WHEN status = 'active' THEN 'completed' ELSE 'canceled' END
     WHERE id IN (
       SELECT g.id FROM groups g
       WHERE g.status IN ('draft', 'active') AND g.ends_at <= statement_timestamp()
       ${
         userId
           ? `AND EXISTS (
         SELECT 1 FROM group_members m WHERE m.group_id = g.id
           AND m.user_id = $1 AND m.status IN ('active', 'preparing')
       ) FOR UPDATE`
           : "ORDER BY g.ends_at, g.id LIMIT 100 FOR UPDATE SKIP LOCKED"
       }
     ) RETURNING id`,
    userId ? [userId] : [],
  );
  if (!rows.length) return;

  // Read members after locking groups, including any join that just committed.
  // Leave left_at null to distinguish finishing from leaving voluntarily.
  await client.query(
    `UPDATE group_members SET status = 'archived'
     WHERE group_id = ANY($1::uuid[]) AND status IN ('active', 'preparing')`,
    [rows.map(({ id }) => id)],
  );
}
