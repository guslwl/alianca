import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import authorization, { membershipOutput } from "@/models/authorization";

export const dynamic = "force-dynamic";

export const GET = controller.withActor(async (actor) => {
  authorization.assertCan(actor, "read:self");
  const actorUser = actor.user;
  return NextResponse.json({
    user: {
      id: actorUser.id,
      email: actorUser.email,
      name: actorUser.name,
      timezone: actorUser.timezone,
      created_at: actorUser.createdAt.toISOString(),
    },
    membership: actor.membership ? membershipOutput(actor.membership) : null,
  });
});
