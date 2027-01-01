import crypto from "node:crypto";
import database, { type QueryExecutor } from "@/infra/database";
import type { User } from "@/models/user";

export const SESSION_DURATION_DAYS = 30;
export const SESSION_RENEWAL_THRESHOLD_DAYS = 15;
export const SESSION_MAX_AGE_SECONDS = SESSION_DURATION_DAYS * 24 * 60 * 60;

export interface SessionRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface CreatedSession {
  session: SessionRecord;
  rawToken: string;
}

export interface ValidSessionResult {
  session: SessionRecord;
  user: User;
  renewed: boolean;
}

interface SessionRow {
  id: string;
  user_id: string;
  expires_at: Date;
  created_at: Date;
}

interface SessionWithUserRow extends SessionRow {
  user_email: string;
  user_name: string | null;
  user_timezone: string;
  user_created_at: Date;
}

export function generateRawToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function isSecureAppUrl(appUrl = process.env.APP_URL): boolean {
  return Boolean(appUrl?.trim().toLowerCase().startsWith("https://"));
}

export function getSessionCookieName(appUrl = process.env.APP_URL): string {
  return isSecureAppUrl(appUrl) ? "__Host-alianca_session" : "alianca_session";
}

export function buildSetSessionCookie(
  rawToken: string,
  appUrl = process.env.APP_URL,
): string {
  const secure = isSecureAppUrl(appUrl);
  const name = getSessionCookieName(appUrl);
  const parts = [
    `${name}=${rawToken}`,
    "Path=/",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
  ];

  if (secure) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

export function buildClearSessionCookie(appUrl = process.env.APP_URL): string {
  const secure = isSecureAppUrl(appUrl);
  const name = getSessionCookieName(appUrl);
  const parts = [`${name}=`, "Path=/", "Max-Age=0", "HttpOnly", "SameSite=Lax"];

  if (secure) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

export function extractSessionTokenFromCookieHeader(
  cookieHeader: string | null,
  appUrl = process.env.APP_URL,
): string | null {
  if (!cookieHeader) {
    return null;
  }

  const targetName = getSessionCookieName(appUrl);
  const pairs = cookieHeader.split(";");

  for (const pair of pairs) {
    const separatorIndex = pair.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const name = pair.slice(0, separatorIndex).trim();
    if (name !== targetName) {
      continue;
    }

    const value = pair.slice(separatorIndex + 1).trim();
    return value.length > 0 ? value : null;
  }

  return null;
}

export async function create(
  userId: string,
  client?: QueryExecutor,
): Promise<CreatedSession> {
  const rawToken = generateRawToken();
  const tokenHash = hashToken(rawToken);

  const result = await database.query<SessionRow>(
    {
      text: `
        INSERT INTO sessions (user_id, token_hash, expires_at)
        VALUES ($1, $2, NOW() + make_interval(days => $3))
        RETURNING id, user_id, expires_at, created_at;
      `,
      values: [userId, tokenHash, SESSION_DURATION_DAYS],
    },
    client,
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error("Failed to create session.");
  }

  return {
    rawToken,
    session: {
      id: row.id,
      userId: row.user_id,
      expiresAt: new Date(row.expires_at),
      createdAt: new Date(row.created_at),
    },
  };
}

export async function findOneValidByToken(
  rawToken: string,
  client?: QueryExecutor,
): Promise<ValidSessionResult | null> {
  if (!rawToken.trim()) {
    return null;
  }

  const tokenHash = hashToken(rawToken);
  const result = await database.query<SessionWithUserRow>(
    {
      text: `
        SELECT
          s.id,
          s.user_id,
          s.expires_at,
          s.created_at,
          u.email AS user_email,
          u.name AS user_name,
          u.timezone AS user_timezone,
          u.created_at AS user_created_at
        FROM sessions s
        INNER JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1
          AND s.expires_at > NOW()
        LIMIT 1;
      `,
      values: [tokenHash],
    },
    client,
  );

  const row = result.rows[0];
  if (!row) {
    return null;
  }

  let expiresAt = new Date(row.expires_at);
  let renewed = false;

  const remainingMs = expiresAt.getTime() - Date.now();
  const thresholdMs = SESSION_RENEWAL_THRESHOLD_DAYS * 24 * 60 * 60 * 1000;

  if (remainingMs < thresholdMs) {
    const updated = await database.query<{ expires_at: Date }>(
      {
        text: `
          UPDATE sessions
          SET expires_at = NOW() + make_interval(days => $2)
          WHERE id = $1
          RETURNING expires_at;
        `,
        values: [row.id, SESSION_DURATION_DAYS],
      },
      client,
    );

    if (updated.rows[0]) {
      expiresAt = new Date(updated.rows[0].expires_at);
      renewed = true;
    }
  }

  return {
    renewed,
    session: {
      id: row.id,
      userId: row.user_id,
      expiresAt,
      createdAt: new Date(row.created_at),
    },
    user: {
      id: row.user_id,
      email: row.user_email,
      name: row.user_name,
      timezone: row.user_timezone,
      createdAt: new Date(row.user_created_at),
    },
  };
}

export async function expireByToken(
  rawToken: string,
  client?: QueryExecutor,
): Promise<boolean> {
  if (!rawToken.trim()) {
    return false;
  }

  const tokenHash = hashToken(rawToken);
  const result = await database.query<{ id: string }>(
    {
      text: `
        DELETE FROM sessions
        WHERE token_hash = $1
        RETURNING id;
      `,
      values: [tokenHash],
    },
    client,
  );

  return result.rows.length > 0;
}

export async function expireAllByUserId(
  userId: string,
  client?: QueryExecutor,
): Promise<void> {
  await database.query(
    {
      text: "DELETE FROM sessions WHERE user_id = $1;",
      values: [userId],
    },
    client,
  );
}

const session = {
  SESSION_DURATION_DAYS,
  SESSION_RENEWAL_THRESHOLD_DAYS,
  SESSION_MAX_AGE_SECONDS,
  generateRawToken,
  hashToken,
  isSecureAppUrl,
  getSessionCookieName,
  buildSetSessionCookie,
  buildClearSessionCookie,
  extractSessionTokenFromCookieHeader,
  create,
  findOneValidByToken,
  expireByToken,
  expireAllByUserId,
};

export default session;
