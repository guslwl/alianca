import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import magicLink from "@/models/magic-link";
import { emailSchema } from "@/models/user";

export const dynamic = "force-dynamic";

const createMagicLinkSchema = z.object({
  email: emailSchema,
  redirect_to: z.string().nullable().optional(),
});

export const POST = controller.withErrorHandling(async (request) => {
  const body = await controller.parseJsonBody(request, createMagicLinkSchema);

  const { id } = await magicLink.create({
    email: body.email,
    redirectTo: body.redirect_to,
    clientIp: controller.getClientIp(request),
  });

  const response = NextResponse.json(
    {
      message: "Se o e-mail for válido, enviamos um link de acesso.",
    },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set({ ...magicLink.intentCookie(), value: id });
  return response;
});
