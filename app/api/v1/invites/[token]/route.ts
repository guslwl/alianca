import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { previewInvite, acceptInvite } from "@/models/group";

type Context = RouteContext<"/api/v1/invites/[token]">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    return NextResponse.json(await previewInvite(actor, (await params).token));
  },
);

export const POST = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    return NextResponse.json(await acceptInvite(actor, (await params).token), {
      status: 201,
    });
  },
);
