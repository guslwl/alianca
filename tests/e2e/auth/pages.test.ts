import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

describe("Auth pages (/login and /auth/verify)", () => {
  let server: TestServer | undefined;

  beforeAll(async () => {
    server = await startTestServer();
  }, TEST_SERVER_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    if (server) {
      await server.stop();
      server = undefined;
    }
  });

  it("renders GET /login with email access form", async () => {
    const response = await fetch(`${server!.baseUrl}/login`);
    expect(response.status).toBe(200);

    const html = await response.text();
    expect(html).toContain("Entrar no Aliança");
    expect(html).toContain("Enviar link de acesso");
    // The unhydrated form must not fall back to a GET with a named address.
    expect(html).toMatch(/<form[^>]*method="post"/i);
    expect(html).not.toMatch(/<input[^>]*name="email"/);
    expect(html).toMatch(/<input[^>]*disabled/);
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain("Ative o JavaScript");
  });

  it("renders GET /auth/verify safely with or without token parameter", async () => {
    const missingTokenResponse = await fetch(`${server!.baseUrl}/auth/verify`);
    expect(missingTokenResponse.status).toBe(200);
    const missingHtml = await missingTokenResponse.text();
    expect(missingHtml).toContain("Link de acesso ausente ou incompleto.");

    const withTokenResponse = await fetch(
      `${server!.baseUrl}/auth/verify?token=sample-token-1234567890`,
    );
    expect(withTokenResponse.status).toBe(200);
    const withTokenHtml = await withTokenResponse.text();
    expect(withTokenHtml).toContain("Confirmar acesso");
    expect(withTokenHtml).toContain("Entrar na Aliança");
    expect(withTokenHtml).toMatch(/<form[^>]*method="post"/i);
    expect(withTokenHtml).toMatch(/<input[^>]*disabled/);
    expect(withTokenHtml).toMatch(/<button[^>]*disabled/);
  });
});
