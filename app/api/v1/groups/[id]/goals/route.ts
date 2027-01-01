import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import { createGoal, createGoalSchema, listGroupGoals } from "@/models/goal";

type Context = RouteContext<"/api/v1/groups/[id]/goals">;

export const GET = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const id = z.uuid().parse((await params).id);
    const rawMemberId = request.nextUrl.searchParams.get("member_id");
    const memberId = rawMemberId ? z.uuid().parse(rawMemberId) : undefined;
    return NextResponse.json(await listGroupGoals(actor, id, memberId));
  },
);

export const POST = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const id = z.uuid().parse((await params).id);
    const body = await controller.parseJsonBody(request, createGoalSchema);
    return NextResponse.json(await createGoal(actor, id, body), {
      status: 201,
    });
  },
);
