import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { z } from "zod";
import { archiveMember } from "@/models/group";

type Context = RouteContext<"/api/v1/groups/[id]/members/[memberId]">;

export const DELETE = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const { id, memberId } = await params;
    return NextResponse.json(
      await archiveMember(actor, z.uuid().parse(id), z.uuid().parse(memberId)),
    );
  },
);
