import { createHash, timingSafeEqual } from "node:crypto";

type CronAccessResult = "allowed" | "unauthorized" | "unavailable";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function cronAccess(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): CronAccessResult {
  const secret = env.CRON_SECRET?.trim();
  if (!secret) {
    return "unavailable";
  }

  const token = /^Bearer +(\S+)$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  if (!token) {
    return "unauthorized";
  }

  return timingSafeEqual(sha256(token), sha256(secret))
    ? "allowed"
    : "unauthorized";
}
