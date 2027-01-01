import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import {
  getCapsule,
  updateHopeNote,
  updateHopeNoteSchema,
} from "@/models/capsule";

type Context = RouteContext<"/api/v1/groups/[id]/capsule">;

export const GET = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const id = z.uuid().parse((await params).id);
    const revealHopeNote =
      request.nextUrl.searchParams.get("reveal_hope_note") === "true";
    return NextResponse.json(await getCapsule(actor, id, { revealHopeNote }));
  },
);

export const PATCH = controller.withActor<Context>(
  async (actor, request, { params }) => {
    const id = z.uuid().parse((await params).id);
    const body = await controller.parseJsonBody(request, updateHopeNoteSchema);
    return NextResponse.json(await updateHopeNote(actor, id, body));
  },
);
