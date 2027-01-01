import { confirmToken, requestToken } from "@/tests/helpers/auth";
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
          Origin: server!.baseUrl,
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

    expect(verifyHtml).toContain("E-mail que recebeu o link");
    expect(verifyHtml).not.toContain("joao@example.com");
    const intent = requestLinkResponse.headers.get("set-cookie");
    expect(intent).toContain("HttpOnly");
    expect(intent).toMatch(/SameSite=Lax/i);
    expect(intent).toContain("Max-Age=900");
    const sameBrowser = await fetch(
      `${server!.baseUrl}/auth/verify?token=${token}`,
      { headers: { Cookie: extractCookiePair(intent) } },
    );
    expect(await sameBrowser.text()).toContain("joao@example.com");
    expect(sameBrowser.headers.has("set-cookie")).toBe(false);
    expect(sameBrowser.headers.get("cache-control")).toContain("no-store");

    const beforePost = await queryTestDatabase<{ used_at: Date | null }>(
      "SELECT used_at FROM magic_links;",
    );
    expect(beforePost.rows[0]?.used_at).toBeNull();

    // POST /api/v1/sessions consumes token, creates user with nullable name, sets HttpOnly cookie
    const createSessionResponse = await fetch(
      `${server!.baseUrl}/api/v1/sessions`,
      {
        method: "POST",
        headers: {
          Origin: server!.baseUrl,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token, email: "joao@example.com" }),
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
      headers: { Origin: server!.baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ token, email: "joao@example.com" }),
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
      headers: { Origin: server!.baseUrl, Cookie: cookiePair },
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
          Origin: server!.baseUrl,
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
        headers: {
          Origin: server!.baseUrl,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token, email: "expirado@example.com" }),
      },
    );
    expect(createSessionResponse.status).toBe(401);
  });

  it("accepts only one concurrent confirmation of the same link", async () => {
    const { baseUrl } = server!;
    const token = await requestToken(baseUrl, "race@example.com");
    expect((await queryTestDatabase("SELECT id FROM users")).rowCount).toBe(0);
    const responses = await Promise.all([
      confirmToken(baseUrl, token),
      confirmToken(baseUrl, token),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 401]);
    expect(responses.filter((r) => r.headers.has("set-cookie"))).toHaveLength(
      1,
    );
    expect((await queryTestDatabase("SELECT id FROM sessions")).rowCount).toBe(
      1,
    );
    expect((await queryTestDatabase("SELECT id FROM users")).rowCount).toBe(1);
  });

  it("preserves the existing user and profile on login", async () => {
    const { baseUrl } = server!;
    const email = "returning@example.com";
    const {
      rows: [user],
    } = await queryTestDatabase<{
      id: string;
      email: string;
      name: string;
      timezone: string;
      created_at: Date;
    }>(
      "INSERT INTO users (email,name,timezone) VALUES ($1,'Ana','Europe/Lisbon') RETURNING id,email,name,timezone,created_at",
      [email],
    );
    const response = await confirmToken(
      baseUrl,
      await requestToken(baseUrl, email),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      user: { ...user, created_at: user.created_at.toISOString() },
    });
    expect((await queryTestDatabase("SELECT id FROM users")).rowCount).toBe(1);
  });

  it("rolls back link consumption and signup when the session insert fails", async () => {
    const { baseUrl } = server!;
    const token = await requestToken(baseUrl, "rollback@example.com");
    await queryTestDatabase(
      "ALTER TABLE sessions ADD CONSTRAINT reject_test_session CHECK (false) NOT VALID",
    );
    try {
      const failed = await confirmToken(baseUrl, token);
      expect(failed.status).toBe(500);
      expect(failed.headers.has("set-cookie")).toBe(false);
      expect(
        (await queryTestDatabase("SELECT used_at FROM magic_links")).rows,
      ).toEqual([{ used_at: null }]);
      expect((await queryTestDatabase("SELECT id FROM users")).rowCount).toBe(
        0,
      );
      expect(
        (await queryTestDatabase("SELECT id FROM sessions")).rowCount,
      ).toBe(0);
    } finally {
      await queryTestDatabase(
        "ALTER TABLE sessions DROP CONSTRAINT reject_test_session",
      );
    }
    expect((await confirmToken(baseUrl, token)).status).toBe(201);
  });

  it("rejects missing or foreign origins and non-JSON bodies before consuming a valid link", async () => {
    const { baseUrl } = server!;
    const token = await requestToken(baseUrl, "origin@example.com");
    for (const [origin, type, status] of [
      [null, "application/json", 403],
      ["null", "application/json", 403],
      ["https://other.example", "application/json", 403],
      [baseUrl, "text/plain", 415],
      [baseUrl, "application/x-www-form-urlencoded", 415],
    ] as const) {
      const response = await fetch(baseUrl + "/api/v1/sessions", {
        method: "POST",
        headers: {
          ...(origin ? { Origin: origin } : {}),
          "Content-Type": type,
        },
        body: JSON.stringify(token),
      });
      expect(response.status).toBe(status);
      expect(response.headers.has("set-cookie")).toBe(false);
    }
    const session = await confirmToken(baseUrl, token);
    expect(session.status).toBe(201);
    const cookie = extractCookiePair(session.headers.get("set-cookie"));
    const logout = await fetch(baseUrl + "/api/v1/sessions", {
      method: "DELETE",
      headers: { Origin: "https://other.example", Cookie: cookie },
    });
    expect(logout.status).toBe(403);
    expect(logout.headers.has("set-cookie")).toBe(false);
    expect(
      (await fetch(baseUrl + "/api/v1/user", { headers: { Cookie: cookie } }))
        .status,
    ).toBe(200);
  });

  it("never prefills the address from an unrelated request or a consumed link", async () => {
    const { baseUrl } = server!;
    const first = await requestToken(baseUrl, "one@example.com");
    const second = await fetch(baseUrl + "/api/v1/magic-links", {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "two@example.com" }),
    });
    expect(second.status).toBe(202);
    const cookie = extractCookiePair(second.headers.get("set-cookie"));
    const message = await getLatestEmail();
    const { token } = extractMagicLink(message!.text);
    const verify = async (value: string) =>
      (
        await fetch(
          baseUrl + "/auth/verify?token=" + encodeURIComponent(value),
          { headers: { Cookie: cookie } },
        )
      ).text();
    const mismatch = await verify(first.token);
    expect(mismatch).toContain("E-mail que recebeu o link");
    expect(mismatch).not.toContain("one@example.com");
    expect(mismatch).not.toContain("two@example.com");
    expect(await verify(token)).toContain("two@example.com");
    expect(
      (await confirmToken(baseUrl, { token, email: "two@example.com" }, cookie))
        .status,
    ).toBe(201);
    expect(await verify(token)).not.toContain("two@example.com");
  });

  it("requires the intended address in a different browser and preserves the link after a mismatch", async () => {
    const { baseUrl } = server!;
    const link = await requestToken(baseUrl, "other-device@example.com");
    const noEmail = await confirmToken(baseUrl, { token: link.token });
    expect(noEmail.status).toBe(400);
    const wrong = await confirmToken(baseUrl, {
      ...link,
      email: "someone@example.com",
    });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.has("set-cookie")).toBe(false);
    expect(
      (await queryTestDatabase("SELECT used_at FROM magic_links")).rows,
    ).toEqual([{ used_at: null }]);
    expect((await queryTestDatabase("SELECT id FROM users")).rowCount).toBe(0);
    const correct = await confirmToken(baseUrl, {
      ...link,
      email: " Other-Device@Example.com ",
    });
    expect(correct.status).toBe(201);
  });

  it("requires explicit consent for the current identity before switching accounts", async () => {
    const { baseUrl } = server!;
    const first = await confirmToken(
      baseUrl,
      await requestToken(baseUrl, "first@example.com"),
    );
    const cookie = extractCookiePair(first.headers.get("set-cookie"));
    const current = (await first.json()).user;
    const other = await requestToken(baseUrl, "second@example.com");
    const profile = (value: string) =>
      fetch(baseUrl + "/api/v1/user", { headers: { Cookie: value } });
    const conflict = await confirmToken(baseUrl, other, cookie);
    expect(conflict.status).toBe(409);
    expect(conflict.headers.has("set-cookie")).toBe(false);
    const { current_user_id } = await conflict.json();
    expect(current_user_id).toBe(current.id);
    expect(await (await profile(cookie)).json()).toMatchObject({
      user: current,
    });
    expect((await queryTestDatabase("SELECT email FROM users")).rows).toEqual([
      { email: current.email },
    ]);
    expect(
      (
        await confirmToken(
          baseUrl,
          { ...other, replace_user_id: "b0c65045-a0ff-4b79-8915-c8d42a2e27f7" },
          cookie,
        )
      ).status,
    ).toBe(409);
    const changed = await confirmToken(
      baseUrl,
      { ...other, replace_user_id: current_user_id },
      cookie,
    );
    expect(changed.status).toBe(201);
    const nextCookie = extractCookiePair(changed.headers.get("set-cookie"));
    expect(await (await profile(nextCookie)).json()).toMatchObject({
      user: { email: other.email },
    });
    expect((await profile(cookie)).status).toBe(401);
    expect((await queryTestDatabase("SELECT id FROM sessions")).rowCount).toBe(
      1,
    );
  });

  it("rotates a same-account session without affecting other devices", async () => {
    const { baseUrl } = server!;
    const login = async (cookie?: string) =>
      confirmToken(
        baseUrl,
        await requestToken(baseUrl, "same@example.com"),
        cookie,
      );
    const original = extractCookiePair(
      (await login()).headers.get("set-cookie"),
    );
    const second = await login();
    const refreshed = await login(original);
    expect(second.status).toBe(201);
    expect(refreshed.status).toBe(201);
    expect(extractCookiePair(refreshed.headers.get("set-cookie"))).not.toBe(
      original,
    );
    expect((await queryTestDatabase("SELECT id FROM sessions")).rowCount).toBe(
      2,
    );
  });

  it("requires reconfirmation when two different links arrive with the same session cookie", async () => {
    const { baseUrl } = server!;
    const email = "first-tab@example.com";
    const original = await confirmToken(
      baseUrl,
      await requestToken(baseUrl, email),
    );
    const cookie = extractCookiePair(original.headers.get("set-cookie"));
    const first = await requestToken(baseUrl, email);
    const second = await requestToken(baseUrl, "second-tab@example.com");
    const [rotation, switchAttempt] = await Promise.all([
      confirmToken(baseUrl, first, cookie),
      confirmToken(baseUrl, second, cookie),
    ]);
    expect(rotation.status).toBe(201);
    expect(switchAttempt.status).toBe(409);
    expect(switchAttempt.headers.has("set-cookie")).toBe(false);

    // Reproduce the ordering where the first tab has already committed.
    const stale = await confirmToken(baseUrl, second, cookie);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ current_user_id: null });
    const fresh = extractCookiePair(rotation.headers.get("set-cookie"));
    const retry = await confirmToken(
      baseUrl,
      { ...second, replace_user_id: null },
      fresh,
    );
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({
      current_user_id: (await original.json()).user.id,
    });
    expect(
      (
        await queryTestDatabase(
          "SELECT email FROM magic_links WHERE used_at IS NULL",
        )
      ).rows,
    ).toEqual([{ email: second.email }]);
    expect((await queryTestDatabase("SELECT id FROM sessions")).rowCount).toBe(
      1,
    );
  });

  it("lets a user explicitly continue with an expired browser cookie", async () => {
    const { baseUrl } = server!;
    const original = await confirmToken(
      baseUrl,
      await requestToken(baseUrl, "old@example.com"),
    );
    const cookie = extractCookiePair(original.headers.get("set-cookie"));
    await queryTestDatabase(
      "UPDATE sessions SET expires_at = NOW() - INTERVAL '1 second'",
    );
    const link = await requestToken(baseUrl, "new@example.com");
    const conflict = await confirmToken(baseUrl, link, cookie);
    expect(conflict.status).toBe(409);
    expect(conflict.headers.has("set-cookie")).toBe(false);
    expect(await conflict.json()).toMatchObject({ current_user_id: null });
    const confirmed = await confirmToken(
      baseUrl,
      { ...link, replace_user_id: null },
      cookie,
    );
    expect(confirmed.status).toBe(201);
    expect(await confirmed.json()).toMatchObject({
      user: { email: link.email },
    });
  });
});
