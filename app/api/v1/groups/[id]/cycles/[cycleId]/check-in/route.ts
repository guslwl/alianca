import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import {
  editCheckIn,
  getCheckInForm,
  submitCheckIn,
  submitCheckInSchema,
} from "@/models/checkin";

type Context = RouteContext<"/api/v1/groups/[id]/cycles/[cycleId]/check-in">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const { id, cycleId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedCycleId = z.uuid().parse(cycleId);
    return NextResponse.json(
      await getCheckInForm(actor, groupId, parsedCycleId),
    );
  },
);

export const POST = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const { id, cycleId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedCycleId = z.uuid().parse(cycleId);
    const body = await controller.parseJsonBody(request, submitCheckInSchema);
    return NextResponse.json(
      await submitCheckIn(actor, groupId, parsedCycleId, body),
      { status: 201 },
    );
  },
);

export const PATCH = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const { id, cycleId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedCycleId = z.uuid().parse(cycleId);
    const body = await controller.parseJsonBody(request, submitCheckInSchema);
    return NextResponse.json(
      await editCheckIn(actor, groupId, parsedCycleId, body),
    );
  },
);
