import { NextResponse, type NextRequest } from "next/server";
import { ZodError, type ZodType } from "zod";
import {
  AppError,
  ForbiddenError,
  InternalServerError,
  TooManyRequestsError,
  ValidationError,
} from "@/infra/errors";
import authorization, { type Actor } from "@/models/authorization";
import sessionModel from "@/models/session";

export interface ResolvedRequestSession {
  actor: Actor;
  rawToken: string | null;
  renewed: boolean;
}

export function getClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  return "127.0.0.1";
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
    rawBody = await request.json();
  } catch (error) {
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
    actor: authorization.createActor(validSession.user, null),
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

  console.error("Unhandled route error:", error);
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
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        const appUrl = process.env.APP_URL?.trim();
        if (
          !appUrl ||
          request.headers.get("origin") !== new URL(appUrl).origin
        ) {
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

const controller = {
  getClientIp,
  parseJsonBody,
  resolveRequestSession,
  onErrorHandler,
  withErrorHandling,
};

export default controller;
