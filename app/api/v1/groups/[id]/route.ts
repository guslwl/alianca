import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { z } from "zod";
import { getGroup, cancelGroup } from "@/models/group";

type Context = RouteContext<"/api/v1/groups/[id]">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const id = z.uuid().parse((await params).id);
    return NextResponse.json(await getGroup(actor, id));
  },
);

export const DELETE = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const id = z.uuid().parse((await params).id);
    return NextResponse.json(await cancelGroup(actor, id));
  },
);
