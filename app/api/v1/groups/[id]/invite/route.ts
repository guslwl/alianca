import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { z } from "zod";
import { groupInvite } from "@/models/group";

type Context = RouteContext<"/api/v1/groups/[id]/invite">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const id = z.uuid().parse((await params).id);
    return NextResponse.json(await groupInvite(actor, id, false));
  },
);

export const POST = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const id = z.uuid().parse((await params).id);
    return NextResponse.json(await groupInvite(actor, id, true));
  },
);
