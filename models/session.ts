import crypto from "node:crypto";
import { getAuthEnv } from "@/infra/env";
import { ConflictError } from "@/infra/errors";
import database, { type QueryExecutor } from "@/infra/database";
import type { User } from "@/models/user";
import type { ActorMembership } from "@/models/authorization";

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
  membership: ActorMembership | null;
  renewed: boolean;
}

interface SessionRow {
  id: string;
  user_id: string;
  expires_at: Date;
  created_at: Date;
}

interface SessionWithUserRow extends SessionRow {
  membership: ActorMembership | null;
  needs_renewal: boolean;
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

export function isSecureAppUrl(appUrl = getAuthEnv().origin): boolean {
  return Boolean(appUrl?.trim().toLowerCase().startsWith("https://"));
}

export function getSessionCookieName(appUrl = getAuthEnv().origin): string {
  return isSecureAppUrl(appUrl) ? "__Host-alianca_session" : "alianca_session";
}

export function buildSetSessionCookie(
  rawToken: string,
  appUrl = getAuthEnv().origin,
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

export function buildClearSessionCookie(appUrl = getAuthEnv().origin): string {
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
  appUrl = getAuthEnv().origin,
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

// A replacement is part of the login transaction. A conflict rolls back
// both the old session deletion and the consumption of the new link.
export async function replaceCurrentSession(
  rawToken: string,
  nextUserId: string,
  confirmedUserId: string | null | undefined,
  client: QueryExecutor,
) {
  const { rows } = await database.query<{ user_id: string }>(
    {
      text: "DELETE FROM sessions WHERE token_hash = $1 AND expires_at > clock_timestamp() RETURNING user_id",
      values: [hashToken(rawToken)],
    },
    client,
  );
  // A missing row can be a rotation in another tab. Don't issue a new
  // cookie from a stale request. A retry with null acknowledges an expired
  // session and must still match the cookie sent with that retry.
  const current = rows[0]?.user_id ?? null;
  if (current !== nextUserId && confirmedUserId !== current) {
    throw new AccountSwitchRequired(current);
  }
}

export class AccountSwitchRequired extends ConflictError {
  constructor(currentUserId: string | null) {
    super({
      message: currentUserId
        ? "Há outra conta aberta neste navegador."
        : "A sessão mudou. Confirme o acesso novamente.",
    });
    this.currentUserId = currentUserId;
  }
  readonly currentUserId: string | null;

  override toJSON() {
    return { ...super.toJSON(), current_user_id: this.currentUserId };
  }
}

export async function findOneValidByToken(
  rawToken: string,
  client?: QueryExecutor,
  { renew = true } = {},
): Promise<ValidSessionResult | null> {
  if (!rawToken.trim()) {
    return null;
  }

  const tokenHash = hashToken(rawToken);
  const read = () =>
    database.query<SessionWithUserRow>(
      {
        text: `
        SELECT
          s.id,
          s.user_id,
          s.expires_at,
          s.created_at,
          s.expires_at < statement_timestamp() + make_interval(days => $2) AS needs_renewal,
          u.email AS user_email,
          u.name AS user_name,
          u.timezone AS user_timezone,
          u.created_at AS user_created_at,
          CASE WHEN m.id IS NOT NULL THEN json_build_object(
            'id', m.id, 'groupId', m.group_id, 'role', m.role,
            'status', m.status, 'firstEligibleCycleNumber', m.first_eligible_cycle_number
          ) END AS membership
        FROM sessions s
        INNER JOIN users u ON u.id = s.user_id
        LEFT JOIN group_members m ON m.user_id = u.id
          AND m.status IN ('preparing', 'active')
          AND EXISTS (
            SELECT 1 FROM groups g WHERE g.id = m.group_id
              AND g.status IN ('draft', 'active') AND g.ends_at > statement_timestamp()
          )
        WHERE s.token_hash = $1
          AND s.expires_at > statement_timestamp()
        LIMIT 1;
      `,
        values: [tokenHash, SESSION_RENEWAL_THRESHOLD_DAYS],
      },
      client,
    );

  let row = (await read()).rows[0];
  if (!row) return null;
  let renewed = false;
  if (renew && row.needs_renewal) {
    // Check wall time after acquiring the lock, even if we waited for a
    // concurrent logout or renewal. A statement snapshot alone is stale here.
    const updated = await database.query<{ expires_at: Date }>(
      {
        text: `
          WITH locked AS MATERIALIZED (
            SELECT id, expires_at FROM sessions WHERE token_hash = $1 FOR UPDATE
          )
          UPDATE sessions AS s
          SET expires_at = clock_timestamp() + make_interval(days => $2)
          FROM locked
          WHERE s.id = locked.id
            AND locked.expires_at > clock_timestamp()
            AND locked.expires_at < clock_timestamp() + make_interval(days => $3)
          RETURNING s.expires_at;
        `,
        values: [
          tokenHash,
          SESSION_DURATION_DAYS,
          SESSION_RENEWAL_THRESHOLD_DAYS,
        ],
      },
      client,
    );
    if (updated.rows[0]) {
      row.expires_at = updated.rows[0].expires_at;
      renewed = true;
    } else {
      // Another request may have renewed the session, or it may now be gone.
      row = (await read()).rows[0];
      if (!row) return null;
    }
  }

  return {
    renewed,
    membership: row.membership,
    session: {
      id: row.id,
      userId: row.user_id,
      expiresAt: new Date(row.expires_at),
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
  replaceCurrentSession,
  expireByToken,
  expireAllByUserId,
};

export default session;
