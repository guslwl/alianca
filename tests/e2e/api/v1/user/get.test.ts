import { Client } from "pg";
import { getTestEnvironment } from "@/tests/helpers/environment";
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

describe("GET /api/v1/user", () => {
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

  it("returns 401 for anonymous and invalid session cookies", async () => {
    const anonResponse = await fetch(`${server!.baseUrl}/api/v1/user`);
    expect(anonResponse.status).toBe(401);

    const invalidResponse = await fetch(`${server!.baseUrl}/api/v1/user`, {
      headers: { Cookie: "alianca_session=invalid-token-value" },
    });
    expect(invalidResponse.status).toBe(401);
  });

  it("renews session expiration when remaining lifetime drops below 15 days", async () => {
    const linkResponse = await fetch(`${server!.baseUrl}/api/v1/magic-links`, {
      method: "POST",
      headers: {
        Origin: server!.baseUrl,
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.50",
      },
      body: JSON.stringify({ email: "renova@example.com" }),
    });
    await linkResponse.body?.cancel();
    expect(linkResponse.status).toBe(202);

    const captured = await getLatestEmail();
    const { token } = extractMagicLink(captured!.text);

    const sessionResponse = await fetch(`${server!.baseUrl}/api/v1/sessions`, {
      method: "POST",
      headers: { Origin: server!.baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ token, email: "renova@example.com" }),
    });
    expect(sessionResponse.status).toBe(201);
    const cookiePair =
      sessionResponse.headers.get("set-cookie")?.split(";")[0] ?? "";

    // Move expires_at to 5 days from now (< 15-day renewal threshold)
    await queryTestDatabase(
      "UPDATE sessions SET expires_at = NOW() + INTERVAL '5 days';",
    );

    const beforeCheck = await queryTestDatabase<{ expires_at: Date }>(
      "SELECT expires_at FROM sessions;",
    );
    const previousExpiry = new Date(beforeCheck.rows[0]!.expires_at).getTime();

    const userResponse = await fetch(`${server!.baseUrl}/api/v1/user`, {
      headers: { Cookie: cookiePair },
    });
    expect(userResponse.status).toBe(200);
    expect(userResponse.headers.get("set-cookie")).toContain(
      "alianca_session=",
    );

    const afterCheck = await queryTestDatabase<{ expires_at: Date }>(
      "SELECT expires_at FROM sessions;",
    );
    const renewedExpiry = new Date(afterCheck.rows[0]!.expires_at).getTime();
    expect(renewedExpiry).toBeGreaterThan(
      previousExpiry + 20 * 24 * 60 * 60 * 1000,
    );
  });

  it("does not renew a fresh session and never revives an expired one", async () => {
    const { baseUrl } = server!;
    const session = await confirmToken(
      baseUrl,
      await requestToken(baseUrl, "expiry@example.com"),
    );
    expect(session.status).toBe(201);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const getUser = () =>
      fetch(baseUrl + "/api/v1/user", { headers: { Cookie: cookie } });
    const expiry = async () =>
      (await queryTestDatabase("SELECT expires_at FROM sessions")).rows;
    const fresh = await expiry();
    const ok = await getUser();
    expect(ok.status).toBe(200);
    expect(ok.headers.has("set-cookie")).toBe(false);
    expect(await expiry()).toEqual(fresh);

    await queryTestDatabase(
      "UPDATE sessions SET expires_at=NOW() - INTERVAL '1 second'",
    );
    const expired = await expiry();
    const denied = await getUser();
    expect(denied.status).toBe(401);
    expect(denied.headers.has("set-cookie")).toBe(false);
    expect(await expiry()).toEqual(expired);
  });

  it.each([
    ["revoked", "DELETE FROM sessions", 401],
    [
      "expired",
      "UPDATE sessions SET expires_at = clock_timestamp() - INTERVAL '1 second'",
      401,
    ],
    [
      "renewed",
      "UPDATE sessions SET expires_at = clock_timestamp() + INTERVAL '27 days'",
      200,
    ],
  ] as const)(
    "rechecks a session %s while renewal waits on a row lock",
    async (_, sql, status) => {
      const { baseUrl } = server!;
      const session = await confirmToken(
        baseUrl,
        await requestToken(baseUrl, "lock@example.com"),
      );
      expect(session.status).toBe(201);
      const cookie = session.headers.get("set-cookie")!.split(";")[0];
      await queryTestDatabase(
        "UPDATE sessions SET expires_at = NOW() + INTERVAL '5 days'",
      );
      const blocker = new Client(getTestEnvironment().database);
      await blocker.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(sql);
        const pending = fetch(baseUrl + "/api/v1/user", {
          headers: { Cookie: cookie },
        });
        // Wait for the real route's renewal query to block before committing.
        await expect
          .poll(
            async () => {
              const result = await blocker.query<{ waiting: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_locks
            WHERE NOT granted
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
          ) AS waiting
        `);
              return result.rows[0].waiting;
            },
            { timeout: 5000, interval: 25 },
          )
          .toBe(true);
        const before = await blocker.query("SELECT expires_at FROM sessions");
        await blocker.query("COMMIT");
        const response = await pending;
        expect(response.status).toBe(status);
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(
          (await queryTestDatabase("SELECT expires_at FROM sessions")).rows,
        ).toEqual(before.rows);
      } finally {
        await blocker.end();
      }
    },
    15_000,
  );
});
