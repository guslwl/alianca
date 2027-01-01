import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import { reactionKindSchema, removeReaction } from "@/models/checkin";

type Context =
  RouteContext<"/api/v1/groups/[id]/check-ins/[checkInId]/reactions/[kind]">;

export const DELETE = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const { id, checkInId, kind } = await params;
    const groupId = z.uuid().parse(id);
    const parsedCheckInId = z.uuid().parse(checkInId);
    const parsedKind = reactionKindSchema.parse(kind);
    return NextResponse.json(
      await removeReaction(actor, groupId, parsedCheckInId, parsedKind),
    );
  },
);
