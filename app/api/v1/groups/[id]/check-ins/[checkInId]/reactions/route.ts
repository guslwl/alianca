import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import { addReaction, createReactionSchema } from "@/models/checkin";

type Context =
  RouteContext<"/api/v1/groups/[id]/check-ins/[checkInId]/reactions">;

export const POST = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const { id, checkInId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedCheckInId = z.uuid().parse(checkInId);
    const body = await controller.parseJsonBody(request, createReactionSchema);
    return NextResponse.json(
      await addReaction(actor, groupId, parsedCheckInId, body),
      { status: 201 },
    );
  },
);
