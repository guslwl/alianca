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
  });
});
