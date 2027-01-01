import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import magicLink from "@/models/magic-link";

export const dynamic = "force-dynamic";

const createMagicLinkSchema = z.object({
  email: z.string().trim().email("Informe um e-mail válido."),
  redirect_to: z.string().nullable().optional(),
});

export const POST = controller.withErrorHandling(async (request) => {
  const body = await controller.parseJsonBody(request, createMagicLinkSchema);

  await magicLink.create({
    email: body.email,
    redirectTo: body.redirect_to,
    clientIp: controller.getClientIp(request),
  });

  return NextResponse.json(
    {
      message: "Se o e-mail for válido, enviamos um link de acesso.",
    },
    { status: 202 },
  );
});
