import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import authorization from "@/models/authorization";
import sessionModel from "@/models/session";

export const dynamic = "force-dynamic";

export const GET = controller.withErrorHandling(async (request) => {
  const resolved = await controller.resolveRequestSession(request);
  authorization.assertCan(resolved.actor, "read:self");

  const actorUser = resolved.actor.user!;
  const response = NextResponse.json(
    {
      user: {
        id: actorUser.id,
        email: actorUser.email,
        name: actorUser.name,
        timezone: actorUser.timezone,
        created_at: actorUser.createdAt.toISOString(),
      },
      membership: resolved.actor.membership,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );

  if (resolved.renewed && resolved.rawToken) {
    response.headers.set(
      "Set-Cookie",
      sessionModel.buildSetSessionCookie(resolved.rawToken),
    );
  }

  return response;
});
