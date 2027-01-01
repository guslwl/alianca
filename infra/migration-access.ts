import { timingSafeEqual } from "node:crypto";

export function migrationAccess(
  request: Request,
  env: Record<string, string | undefined> = process.env,
) {
  const secret = env.MIGRATIONS_SECRET?.trim();
  if (!secret) {
    const host = request.headers.get("host") ?? "";
    const origin = request.headers.get("origin");
    const localDev =
      env.NODE_ENV === "development" &&
      env.VERCEL !== "1" &&
      /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) &&
      (!origin || origin === "http://" + host || origin === "https://" + host);
    return localDev ? "allowed" : "unavailable";
  }

  const token = /^Bearer +(\S+)$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  if (!token) return "unauthorized";
  const actual = Buffer.from(token);
  const expected = Buffer.from(secret);
  return actual.length === expected.length && timingSafeEqual(actual, expected)
    ? "allowed"
    : "unauthorized";
}
