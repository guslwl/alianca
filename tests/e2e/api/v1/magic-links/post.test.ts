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

describe("POST /api/v1/magic-links", () => {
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
    await queryTestDatabase("DELETE FROM rate_limits;");
    await queryTestDatabase("DELETE FROM magic_links;");
  });

  afterAll(async () => {
    if (server) {
      await server.stop();
      server = undefined;
    }
  });

  it("validates email and rejects external redirect_to targets", async () => {
    const invalidEmailResponse = await fetch(
      `${server!.baseUrl}/api/v1/magic-links`,
      {
        method: "POST",
        headers: {
          Origin: server!.baseUrl,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "not-an-email" }),
      },
    );
    expect(invalidEmailResponse.status).toBe(400);

    const externalRedirectResponse = await fetch(
      `${server!.baseUrl}/api/v1/magic-links`,
      {
        method: "POST",
        headers: {
          Origin: server!.baseUrl,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "ana@example.com",
          redirect_to: "https://evil.example.com",
        }),
      },
    );
    expect(externalRedirectResponse.status).toBe(400);

    const protocolRelativeResponse = await fetch(
      `${server!.baseUrl}/api/v1/magic-links`,
      {
        method: "POST",
        headers: {
          Origin: server!.baseUrl,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "ana@example.com",
          redirect_to: "//evil.example.com",
        }),
      },
    );
    expect(protocolRelativeResponse.status).toBe(400);
  });

  it("stores only hashed token in Postgres and delivers a real email via Mailpit", async () => {
    const response = await fetch(`${server!.baseUrl}/api/v1/magic-links`, {
      method: "POST",
      headers: {
        Origin: server!.baseUrl,
        "Content-Type": "application/json",
        "X-Forwarded-For": "198.51.100.10",
      },
      body: JSON.stringify({
        email: "  Ana.Silva@Example.com ",
        redirect_to: "/onboarding",
      }),
    });

    expect(response.status).toBe(202);
    const body = (await response.json()) as { message: string };
    expect(body.message).toBe(
      "Se o e-mail for válido, enviamos um link de acesso.",
    );

    const captured = await getLatestEmail();
    expect(captured).not.toBeNull();
    expect(captured!.to).toContain("ana.silva@example.com");

    const { url, token } = extractMagicLink(captured!.text);
    expect(url.pathname).toBe("/auth/verify");
    expect(token.length).toBeGreaterThanOrEqual(32);

    const rows = await queryTestDatabase<{
      email: string;
      token_hash: string;
      redirect_to: string | null;
      used_at: Date | null;
    }>("SELECT email, token_hash, redirect_to, used_at FROM magic_links;");

    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.email).toBe("ana.silva@example.com");
    expect(rows.rows[0]?.token_hash).not.toBe(token);
    expect(rows.rows[0]?.token_hash).toHaveLength(64);
    expect(rows.rows[0]?.redirect_to).toBe("/onboarding");
    expect(rows.rows[0]?.used_at).toBeNull();
  });

  it("enforces persistent email rate limit with 429 and Retry-After", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const okResponse = await fetch(`${server!.baseUrl}/api/v1/magic-links`, {
        method: "POST",
        headers: {
          Origin: server!.baseUrl,
          "Content-Type": "application/json",
          "X-Forwarded-For": `198.51.100.${20 + attempt}`,
        },
        body: JSON.stringify({ email: "limite@example.com" }),
      });
      await okResponse.body?.cancel();
      expect(okResponse.status).toBe(202);
    }

    const blockedResponse = await fetch(
      `${server!.baseUrl}/api/v1/magic-links`,
      {
        method: "POST",
        headers: {
          Origin: server!.baseUrl,
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100.99",
        },
        body: JSON.stringify({ email: "limite@example.com" }),
      },
    );

    expect(blockedResponse.status).toBe(429);
    expect(Number(blockedResponse.headers.get("retry-after"))).toBeGreaterThan(
      0,
    );
  });

  it("rejects ambiguous redirects and foreign origins before storing a token", async () => {
    const { baseUrl } = server!;
    const post = (redirect_to: string, origin = baseUrl) =>
      fetch(baseUrl + "/api/v1/magic-links", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email: "redirect@example.com", redirect_to }),
      });
    for (const path of [
      "/\t/other.example",
      "/\\other.example",
      "/a/..//other.example",
      "/path\u0000name",
      "/a/%2e%2e//other.example",
    ]) {
      expect((await post(path)).status).toBe(400);
    }
    expect((await post("/", "https://other.example")).status).toBe(403);
    expect(
      (await queryTestDatabase("SELECT id FROM magic_links")).rowCount,
    ).toBe(0);
    expect(await getLatestEmail()).toBeNull();
    expect((await post("/login/../mural?q=1#today")).status).toBe(202);
    expect(
      (await queryTestDatabase("SELECT redirect_to FROM magic_links")).rows,
    ).toEqual([{ redirect_to: "/mural?q=1#today" }]);
  });

  it("enforces a shared direct IP quota despite changing forwarded headers", async () => {
    const { baseUrl } = server!;
    const request = (i: number) =>
      fetch(baseUrl + "/api/v1/magic-links", {
        method: "POST",
        headers: {
          Origin: baseUrl,
          "Content-Type": "application/json",
          "X-Forwarded-For": "198.51.100." + (i + 1),
          "X-Real-IP": "203.0.113." + (i + 1),
          "X-Vercel-Forwarded-For": "192.0.2." + (i + 1),
        },
        body: JSON.stringify({ email: "recipient" + i + "@example.com" }),
      });
    for (let i = 0; i < 15; i++) {
      const response = await request(i);
      await response.body?.cancel();
      expect(response.status).toBe(202);
    }
    const blocked = await request(15);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(
      (await queryTestDatabase("SELECT id FROM magic_links")).rowCount,
    ).toBe(15);
  }, 30_000);

  it("limits email length before quotas, storage and delivery", async () => {
    const { baseUrl } = server!;
    const post = (email: string) =>
      fetch(baseUrl + "/api/v1/magic-links", {
        method: "POST",
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
    const max =
      "a".repeat(64) +
      "@" +
      "b".repeat(63) +
      "." +
      "c".repeat(63) +
      "." +
      "d".repeat(61);
    expect(max).toHaveLength(254);
    for (const address of [
      max + "d",
      "x".repeat(65) + "@example.com",
      "a@" + "b".repeat(64) + ".com",
      "x".repeat(4000) + "@example.com",
    ]) {
      const invalid = await post(address);
      expect(invalid.status).toBe(400);
      expect(await invalid.text()).not.toContain(address);
    }
    expect(
      (await queryTestDatabase("SELECT key FROM rate_limits")).rowCount,
    ).toBe(0);
    expect(
      (await queryTestDatabase("SELECT id FROM magic_links")).rowCount,
    ).toBe(0);
    expect(await getLatestEmail()).toBeNull();
    expect((await post(max)).status).toBe(202);
    expect((await getLatestEmail())?.to).toContain(max);
  });
});
