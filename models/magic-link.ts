import crypto from "node:crypto";
import database, { type QueryExecutor } from "@/infra/database";
import emailService from "@/infra/email";
import { UnauthorizedError, ValidationError } from "@/infra/errors";
import rateLimit from "@/models/rate-limit";
import userModel from "@/models/user";

export const MAGIC_LINK_EXPIRATION_MINUTES = 15;
export const MAGIC_LINK_RATE_WINDOW_SECONDS = 15 * 60;
export const MAGIC_LINK_IP_LIMIT = 15;
export const MAGIC_LINK_EMAIL_LIMIT = 5;

interface MagicLinkRow {
  id: string;
  email: string;
  redirect_to: string | null;
}

export interface ConsumedMagicLink {
  id: string;
  email: string;
  redirectTo: string | null;
}

export function hashMagicLinkToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function validateRedirectTo(
  redirectTo: string | null | undefined,
): string | null {
  if (redirectTo === undefined || redirectTo === null) {
    return null;
  }

  const trimmed = redirectTo.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const base = new URL(getAppBaseUrl());
  const target = trimmed.length <= 500 ? URL.parse(trimmed, base) : null;
  if (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !/[\p{Cc}\\]/u.test(redirectTo) &&
    target?.origin === base.origin &&
    !target.pathname.startsWith("//")
  ) {
    const path = target.pathname + target.search + target.hash;
    if (path.length <= 500) return path;
  }

  throw new ValidationError({
    message: "O destino de redirecionamento informado é inválido.",
    action: "Informe um caminho interno começando com '/'.",
  });
}

function getAppBaseUrl(): string {
  return process.env.APP_URL?.trim() || "http://localhost:3000";
}

export async function create({
  email: rawEmail,
  redirectTo,
  clientIp,
}: {
  email: string;
  redirectTo?: string | null;
  clientIp: string;
}): Promise<{ id: string }> {
  const email = userModel.normalizeEmail(rawEmail);
  const safeRedirectTo = validateRedirectTo(redirectTo);

  await rateLimit.assertWithinLimit({
    key: `magic:ip:${clientIp}`,
    limit: MAGIC_LINK_IP_LIMIT,
    windowSeconds: MAGIC_LINK_RATE_WINDOW_SECONDS,
  });

  await rateLimit.assertWithinLimit({
    key: `magic:email:${email}`,
    limit: MAGIC_LINK_EMAIL_LIMIT,
    windowSeconds: MAGIC_LINK_RATE_WINDOW_SECONDS,
  });

  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashMagicLinkToken(rawToken);

  const result = await database.query<{ id: string }>({
    text: `
      INSERT INTO magic_links (email, token_hash, redirect_to, expires_at)
      VALUES ($1, $2, $3, NOW() + make_interval(mins => $4))
      RETURNING id;
    `,
    values: [email, tokenHash, safeRedirectTo, MAGIC_LINK_EXPIRATION_MINUTES],
  });

  const created = result.rows[0];
  if (!created) {
    throw new Error("Failed to insert magic link.");
  }

  const verifyUrl = new URL("/auth/verify", getAppBaseUrl());
  verifyUrl.searchParams.set("token", rawToken);

  await emailService.sendMagicLinkEmail({
    to: email,
    verifyUrl: verifyUrl.toString(),
    idempotencyKey: `magic-link:${created.id}`,
  });

  return { id: created.id };
}

export async function consume(
  rawToken: string,
  client?: QueryExecutor,
): Promise<ConsumedMagicLink> {
  const trimmedToken = rawToken.trim();
  if (trimmedToken.length < 16) {
    throw new UnauthorizedError({
      message: "Link de acesso inválido ou expirado.",
      action: "Solicite um novo link de acesso na tela de entrada.",
    });
  }

  const tokenHash = hashMagicLinkToken(trimmedToken);
  const result = await database.query<MagicLinkRow>(
    {
      text: `
        UPDATE magic_links
        SET used_at = NOW()
        WHERE token_hash = $1
          AND used_at IS NULL
          AND expires_at > NOW()
        RETURNING id, email, redirect_to;
      `,
      values: [tokenHash],
    },
    client,
  );

  const row = result.rows[0];
  if (!row) {
    throw new UnauthorizedError({
      message: "Link de acesso inválido ou expirado.",
      action: "Solicite um novo link de acesso na tela de entrada.",
    });
  }

  return {
    id: row.id,
    email: row.email,
    redirectTo: validateRedirectTo(row.redirect_to),
  };
}

const magicLink = {
  MAGIC_LINK_EXPIRATION_MINUTES,
  MAGIC_LINK_RATE_WINDOW_SECONDS,
  MAGIC_LINK_IP_LIMIT,
  MAGIC_LINK_EMAIL_LIMIT,
  hashMagicLinkToken,
  validateRedirectTo,
  create,
  consume,
};

export default magicLink;
