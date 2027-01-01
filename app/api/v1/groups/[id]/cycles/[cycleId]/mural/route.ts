import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import { getCycleMural } from "@/models/checkin";

type Context = RouteContext<"/api/v1/groups/[id]/cycles/[cycleId]/mural">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const { id, cycleId } = await params;
    const groupId = z.uuid().parse(id);
    const parsedCycleId = z.uuid().parse(cycleId);
    return NextResponse.json(
      await getCycleMural(actor, groupId, parsedCycleId),
    );
  },
);
