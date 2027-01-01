import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { z } from "zod";
import { leaveGroup } from "@/models/group";

type Context = RouteContext<"/api/v1/groups/[id]/membership">;

export const DELETE = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const id = z.uuid().parse((await params).id);
    return NextResponse.json(await leaveGroup(actor, id));
  },
);
