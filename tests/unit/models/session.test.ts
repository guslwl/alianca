import { describe, expect, it } from "vitest";
import session from "@/models/session";

describe("session cookies", () => {
  it("uses the same host-only secure cookie for HTTPS login, renewal and logout", () => {
    const url = "https://alianca.example";
    const cookie = session.buildSetSessionCookie("token", url);
    expect(cookie).toBe(
      "__Host-alianca_session=token; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure",
    );
    expect(
      session.extractSessionTokenFromCookieHeader(
        "alianca_session=other; __Host-alianca_session=token",
        url,
      ),
    ).toBe("token");
    expect(
      session.extractSessionTokenFromCookieHeader("alianca_session=other", url),
    ).toBeNull();
    expect(session.buildClearSessionCookie(url)).toBe(
      "__Host-alianca_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure",
    );
  });
});
