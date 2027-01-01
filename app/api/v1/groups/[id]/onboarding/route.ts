import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { z } from "zod";
import {
  getOnboarding,
  completeOnboarding,
  onboardingSchema,
} from "@/models/onboarding";

type Context = RouteContext<"/api/v1/groups/[id]/onboarding">;

export const GET = controller.withActor<Context>(
  async (actor, _request, { params }) => {
    const id = z.uuid().parse((await params).id);
    return NextResponse.json(await getOnboarding(actor, id));
  },
);

export const POST = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const id = z.uuid().parse((await params).id);
    const body = await controller.parseJsonBody(request, onboardingSchema);
    return NextResponse.json(await completeOnboarding(actor, id, body));
  },
);
