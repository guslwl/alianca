import { headers } from "next/headers";
import session from "@/models/session";

export async function readActor() {
  const token = session.extractSessionTokenFromCookieHeader(
    (await headers()).get("cookie"),
  );
  if (!token) return null;
  // O Server Component não pode renovar o cookie.
  const current = await session.findOneValidByToken(token, undefined, {
    renew: false,
  });
  if (!current) return null;

  return { user: current.user, membership: current.membership };
}
