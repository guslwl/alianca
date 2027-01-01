import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { createGroup, createGroupSchema } from "@/models/group";

export const POST = controller.withActor(async (actor, request) => {
  const body = await controller.parseJsonBody(request, createGroupSchema);
  return NextResponse.json(await createGroup(actor, body), { status: 201 });
});
