import { NextResponse } from "next/server";
import controller from "@/infra/controller";
import { requestDeletion } from "@/models/deletion-request";

export const POST = controller.withActor(async (actor) =>
  NextResponse.json(await requestDeletion(actor, true)),
);
export const DELETE = controller.withActor(async (actor) =>
  NextResponse.json(await requestDeletion(actor, false)),
);
