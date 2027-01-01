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
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "not-an-email" }),
      },
    );
    expect(invalidEmailResponse.status).toBe(400);

    const externalRedirectResponse = await fetch(
      `${server!.baseUrl}/api/v1/magic-links`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
        headers: { "Content-Type": "application/json" },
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
});
