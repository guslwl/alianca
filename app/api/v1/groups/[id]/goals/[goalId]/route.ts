import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import { getGoal, updateGoal, updateGoalSchema } from "@/models/goal";

type Context = RouteContext<"/api/v1/groups/[id]/goals/[goalId]">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const { id, goalId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedGoalId = z.uuid().parse(goalId);
    return NextResponse.json(await getGoal(actor, groupId, parsedGoalId));
  },
);

export const PATCH = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const { id, goalId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedGoalId = z.uuid().parse(goalId);
    const body = await controller.parseJsonBody(request, updateGoalSchema);
    return NextResponse.json(
      await updateGoal(actor, groupId, parsedGoalId, body),
    );
  },
);
