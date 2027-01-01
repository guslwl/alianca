import { NextResponse } from "next/server";
import { z } from "zod";
import controller from "@/infra/controller";
import database from "@/infra/database";
import { UnauthorizedError } from "@/infra/errors";
import magicLink from "@/models/magic-link";
import sessionModel from "@/models/session";
import userModel, { emailSchema } from "@/models/user";

export const dynamic = "force-dynamic";

const createSessionSchema = z.object({
  email: emailSchema,
  replace_user_id: z.uuid().nullable().optional(),
  token: z.string().trim().min(1, "Informe o token de acesso."),
});

export const POST = controller.withErrorHandling(async (request) => {
  const body = await controller.parseJsonBody(request, createSessionSchema);

  const previousToken = sessionModel.extractSessionTokenFromCookieHeader(
    request.headers.get("cookie"),
  );
  const { user, rawToken, redirectTo } = await database.withTransaction(
    async (client) => {
      const consumed = await magicLink.consume(body.token, client);
      if (consumed.email !== body.email) {
        throw new UnauthorizedError({
          message: "Confira o e-mail e o link de acesso.",
        });
      }
      const foundOrCreatedUser = await userModel.findOrCreateByEmail(
        consumed.email,
        client,
      );
      if (previousToken) {
        await sessionModel.replaceCurrentSession(
          previousToken,
          foundOrCreatedUser.id,
          body.replace_user_id,
          client,
        );
      }
      const createdSession = await sessionModel.create(
        foundOrCreatedUser.id,
        client,
      );

      return {
        user: foundOrCreatedUser,
        rawToken: createdSession.rawToken,
        redirectTo: consumed.redirectTo ?? "/",
      };
    },
  );

  const response = NextResponse.json(
    {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        timezone: user.timezone,
        created_at: user.createdAt.toISOString(),
      },
      redirect_to: redirectTo,
    },
    {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );

  response.headers.set(
    "Set-Cookie",
    sessionModel.buildSetSessionCookie(rawToken),
  );
  return response;
});

export const DELETE = controller.withErrorHandling(async (request) => {
  const rawToken = sessionModel.extractSessionTokenFromCookieHeader(
    request.headers.get("cookie"),
  );

  if (rawToken) {
    await sessionModel.expireByToken(rawToken);
  }

  const response = NextResponse.json(
    { ok: true },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );

  response.headers.set("Set-Cookie", sessionModel.buildClearSessionCookie());
  return response;
});
