import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { queryTestDatabase } from "@/tests/helpers/database";
import {
  clearMailbox,
  extractMagicLink,
  getLatestEmail,
} from "@/tests/helpers/email";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) {
    throw new Error("Expected Set-Cookie header to be present.");
  }
  return setCookieHeader.split(";")[0] ?? "";
}

describe("POST and DELETE /api/v1/sessions", () => {
  let server: TestServer | undefined;

  beforeAll(async () => {
    server = await startTestServer();
    const response = await fetch(`${server.baseUrl}/api/v1/migrations`, {
      method: "POST",
    });
    await response.body?.cancel();
  }, TEST_SERVER_HOOK_TIMEOUT_MS);

  beforeEach(async () => {
    await clearMailbox();
    await queryTestDatabase("DELETE FROM sessions;");
    await queryTestDatabase("DELETE FROM magic_links;");
    await queryTestDatabase("DELETE FROM rate_limits;");
    await queryTestDatabase("DELETE FROM users;");
  });

  afterAll(async () => {
    if (server) {
      await server.stop();
      server = undefined;
    }
  });

  it("completes GET /auth/verify -> POST /api/v1/sessions -> GET /api/v1/user -> DELETE /api/v1/sessions", async () => {
    const requestLinkResponse = await fetch(
      `${server!.baseUrl}/api/v1/magic-links`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.10",
        },
        body: JSON.stringify({
          email: "joao@example.com",
          redirect_to: "/mural",
        }),
      },
    );
    await requestLinkResponse.body?.cancel();
    expect(requestLinkResponse.status).toBe(202);

    const captured = await getLatestEmail();
    expect(captured).not.toBeNull();
    const { token } = extractMagicLink(captured!.text);

    // GET /auth/verify must NOT consume the token (protects against email scanners)
    const verifyPageResponse = await fetch(
      `${server!.baseUrl}/auth/verify?token=${encodeURIComponent(token)}`,
    );
    expect(verifyPageResponse.status).toBe(200);
    const verifyHtml = await verifyPageResponse.text();
    expect(verifyHtml).toContain("Entrar na Aliança");

    const beforePost = await queryTestDatabase<{ used_at: Date | null }>(
      "SELECT used_at FROM magic_links;",
    );
    expect(beforePost.rows[0]?.used_at).toBeNull();

    // POST /api/v1/sessions consumes token, creates user with nullable name, sets HttpOnly cookie
    const createSessionResponse = await fetch(
      `${server!.baseUrl}/api/v1/sessions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      },
    );

    expect(createSessionResponse.status).toBe(201);
    const setCookie = createSessionResponse.headers.get("set-cookie");
    expect(setCookie).toContain("alianca_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const sessionBody = (await createSessionResponse.json()) as {
      user: { id: string; email: string; name: string | null };
      redirect_to: string;
    };
    expect(sessionBody.user.email).toBe("joao@example.com");
    expect(sessionBody.user.name).toBeNull();
    expect(sessionBody.redirect_to).toBe("/mural");

    // Replaying the same magic link must fail with 401
    const replayResponse = await fetch(`${server!.baseUrl}/api/v1/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(replayResponse.status).toBe(401);

    // Authenticated request works with the returned cookie
    const cookiePair = extractCookiePair(setCookie);
    const userResponse = await fetch(`${server!.baseUrl}/api/v1/user`, {
      headers: { Cookie: cookiePair },
    });
    expect(userResponse.status).toBe(200);
    const userBody = (await userResponse.json()) as {
      user: { id: string; email: string; name: string | null };
      membership: null;
    };
    expect(userBody.user.id).toBe(sessionBody.user.id);
    expect(userBody.user.email).toBe("joao@example.com");
    expect(userBody.membership).toBeNull();

    // DELETE /api/v1/sessions invalidates session and clears cookie
    const logoutResponse = await fetch(`${server!.baseUrl}/api/v1/sessions`, {
      method: "DELETE",
      headers: { Cookie: cookiePair },
    });
    expect(logoutResponse.status).toBe(200);
    expect(logoutResponse.headers.get("set-cookie")).toContain("Max-Age=0");

    // Old cookie is now rejected
    const afterLogoutResponse = await fetch(`${server!.baseUrl}/api/v1/user`, {
      headers: { Cookie: cookiePair },
    });
    expect(afterLogoutResponse.status).toBe(401);
  });

  it("rejects expired magic links with 401", async () => {
    const requestLinkResponse = await fetch(
      `${server!.baseUrl}/api/v1/magic-links`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": "203.0.113.11",
        },
        body: JSON.stringify({ email: "expirado@example.com" }),
      },
    );
    await requestLinkResponse.body?.cancel();
    expect(requestLinkResponse.status).toBe(202);

    const captured = await getLatestEmail();
    const { token } = extractMagicLink(captured!.text);

    await queryTestDatabase(
      "UPDATE magic_links SET expires_at = NOW() - INTERVAL '1 minute';",
    );

    const createSessionResponse = await fetch(
      `${server!.baseUrl}/api/v1/sessions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      },
    );
    expect(createSessionResponse.status).toBe(401);
  });
});
