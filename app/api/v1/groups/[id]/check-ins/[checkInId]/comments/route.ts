import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import { addComment, createCommentSchema } from "@/models/checkin";

type Context =
  RouteContext<"/api/v1/groups/[id]/check-ins/[checkInId]/comments">;

export const POST = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const { id, checkInId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedCheckInId = z.uuid().parse(checkInId);
    const body = await controller.parseJsonBody(request, createCommentSchema);
    return NextResponse.json(
      await addComment(actor, groupId, parsedCheckInId, body),
      { status: 201 },
    );
  },
);
