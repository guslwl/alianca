import database, { type QueryExecutor } from "@/infra/database";
import { TooManyRequestsError } from "@/infra/errors";

interface RateLimitRow {
  count: number;
  reset_at: Date;
}

export interface RateLimitConsumeInput {
  key: string;
  limit: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  remaining: number;
  resetAt: Date;
}

export async function consume(
  { key, limit, windowSeconds }: RateLimitConsumeInput,
  client?: QueryExecutor,
): Promise<RateLimitResult> {
  const result = await database.query<RateLimitRow>(
    {
      text: `
        INSERT INTO rate_limits (key, count, reset_at)
        VALUES ($1, 1, NOW() + make_interval(secs => $2))
        ON CONFLICT (key) DO UPDATE
        SET
          count = CASE
            WHEN rate_limits.reset_at <= NOW() THEN 1
            ELSE rate_limits.count + 1
          END,
          reset_at = CASE
            WHEN rate_limits.reset_at <= NOW()
              THEN NOW() + make_interval(secs => $2)
            ELSE rate_limits.reset_at
          END
        RETURNING count, reset_at;
      `,
      values: [key, windowSeconds],
    },
    client,
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error("Rate limit upsert returned no rows.");
  }

  const resetAt = new Date(row.reset_at);
  return {
    allowed: row.count <= limit,
    count: row.count,
    remaining: Math.max(0, limit - row.count),
    resetAt,
  };
}

export async function assertWithinLimit(
  input: RateLimitConsumeInput,
  client?: QueryExecutor,
): Promise<RateLimitResult> {
  const result = await consume(input, client);

  if (!result.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((result.resetAt.getTime() - Date.now()) / 1000),
    );
    throw new TooManyRequestsError({ retryAfterSeconds });
  }

  return result;
}

const rateLimit = {
  consume,
  assertWithinLimit,
};

export default rateLimit;
