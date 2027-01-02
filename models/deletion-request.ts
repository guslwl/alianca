import database from "@/infra/database";
import { assertCan, type AuthenticatedActor } from "@/models/authorization";
export async function pendingDeletion(actor: AuthenticatedActor) {
  assertCan(actor, "read:self");
  const { rows } = await database.query<{ requested_at: Date }>({
    text: "SELECT requested_at FROM deletion_requests WHERE user_id=$1",
    values: [actor.user.id],
  });
  return rows[0]?.requested_at ?? null;
}

export async function requestDeletion(
  actor: AuthenticatedActor,
  request: boolean,
) {
  assertCan(actor, "update:self");
  await database.query({
    text: request
      ? "INSERT INTO deletion_requests(user_id) VALUES($1) ON CONFLICT DO NOTHING"
      : "DELETE FROM deletion_requests WHERE user_id=$1",
    values: [actor.user.id],
  });
  return { pending: request };
}
