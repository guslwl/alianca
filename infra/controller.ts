import { isIP } from "node:net";
import { getAuthEnv } from "@/infra/env";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError, type ZodType } from "zod";
import {
  AppError,
  ForbiddenError,
  InternalServerError,
  TooManyRequestsError,
  UnauthorizedError,
  ValidationError,
} from "@/infra/errors";
import authorization, {
  type Actor,
  type AuthenticatedActor,
} from "@/models/authorization";
import sessionModel from "@/models/session";

export interface ResolvedRequestSession {
  actor: Actor;
  rawToken: string | null;
  renewed: boolean;
}

// Only Vercel's edge is trusted to supply the client IP. Direct connections
// share a quota instead of letting the caller select its own rate-limit key.
export function getClientIp(
  request: Request,
  vercel = getAuthEnv().vercel,
): string {
  if (!vercel) return "direct";
  const ip = request.headers.get("x-vercel-forwarded-for")?.trim() ?? "";
  switch (isIP(ip)) {
    case 4:
      return ip;
    case 6:
      return ip.includes("%")
        ? "unknown"
        : new URL("http://[" + ip + "]/").hostname.slice(1, -1);
    default:
      return "unknown";
  }
}

const maxJsonBytes = 128 * 1024;

async function readJson(request: Request): Promise<unknown> {
  const tooLarge = () =>
    new ValidationError({
      statusCode: 413,
      message: "O corpo da requisição excede 128 KiB.",
    });
  if (Number(request.headers.get("content-length")) > maxJsonBytes)
    throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new ValidationError();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxJsonBytes) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } finally {
    reader.releaseLock();
  }
}

export async function parseJsonBody<T>(
  request: Request,
  schema: ZodType<T>,
): Promise<T> {
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim();
  if (mediaType?.toLowerCase() !== "application/json") {
    throw new ValidationError({
      message: "Envie os dados em formato JSON.",
      statusCode: 415,
    });
  }

  let rawBody: unknown;
  try {
    rawBody = await readJson(request);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError({
      message: "O corpo da requisição não é um JSON válido.",
      cause: error,
    });
  }

  return schema.parse(rawBody);
}

export async function resolveRequestSession(
  request: Request,
): Promise<ResolvedRequestSession> {
  const rawToken = sessionModel.extractSessionTokenFromCookieHeader(
    request.headers.get("cookie"),
  );

  if (!rawToken) {
    return {
      actor: authorization.createAnonymousActor(),
      rawToken: null,
      renewed: false,
    };
  }

  const validSession = await sessionModel.findOneValidByToken(rawToken);
  if (!validSession) {
    return {
      actor: authorization.createAnonymousActor(),
      rawToken,
      renewed: false,
    };
  }

  return {
    actor: authorization.createActor(
      validSession.user,
      validSession.membership,
    ),
    rawToken,
    renewed: validSession.renewed,
  };
}

export function onErrorHandler(error: unknown): NextResponse {
  if (error instanceof ZodError) {
    const firstIssue = error.issues[0];
    const validationError = new ValidationError({
      message: firstIssue?.message || "Os dados enviados são inválidos.",
      cause: error,
    });
    return NextResponse.json(validationError.toJSON(), {
      status: validationError.statusCode,
    });
  }

  if (error instanceof TooManyRequestsError) {
    const headers: Record<string, string> = {};
    if (error.retryAfterSeconds !== undefined) {
      headers["Retry-After"] = String(error.retryAfterSeconds);
    }

    return NextResponse.json(error.toJSON(), {
      status: error.statusCode,
      headers,
    });
  }

  if (error instanceof AppError) {
    return NextResponse.json(error.toJSON(), { status: error.statusCode });
  }

  console.error(
    "Unhandled route error",
    error instanceof Error ? error.name : "UnknownError",
  );
  const internalError = new InternalServerError({ cause: error });
  return NextResponse.json(internalError.toJSON(), {
    status: internalError.statusCode,
  });
}

export function withErrorHandling<TContext = unknown>(
  handler: (request: NextRequest, context: TContext) => Promise<NextResponse>,
): (request: NextRequest, context: TContext) => Promise<NextResponse> {
  return async (request: NextRequest, context: TContext) => {
    try {
      const { origin } = getAuthEnv();
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        if (request.headers.get("origin") !== origin) {
          throw new ForbiddenError({
            message: "Origem da solicitação inválida.",
          });
        }
      }
      return await handler(request, context);
    } catch (error) {
      return onErrorHandler(error);
    }
  };
}

export function withActor<TContext = unknown>(
  handler: (
    actor: AuthenticatedActor,
    request: NextRequest,
    context: TContext,
  ) => Promise<NextResponse>,
) {
  return withErrorHandling<TContext>(async (request, context) => {
    const { actor, renewed, rawToken } = await resolveRequestSession(request);
    if (!actor.user) throw new UnauthorizedError();
    const response = await handler(
      { user: actor.user, membership: actor.membership },
      request,
      context,
    ).catch(onErrorHandler);
    response.headers.set("Cache-Control", "no-store");
    if (renewed && rawToken) {
      response.headers.set(
        "Set-Cookie",
        sessionModel.buildSetSessionCookie(rawToken),
      );
    }
    return response;
  });
}

const controller = {
  withActor,
  getClientIp,
  parseJsonBody,
  resolveRequestSession,
  onErrorHandler,
  withErrorHandling,
};

export default controller;
