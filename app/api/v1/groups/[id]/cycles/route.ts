import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import { listGroupCycles } from "@/models/cycle";

type Context = RouteContext<"/api/v1/groups/[id]/cycles">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const id = z.uuid().parse((await params).id);
    return NextResponse.json(await listGroupCycles(actor, id));
  },
);
