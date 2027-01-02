import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

describe("Next.js production server", () => {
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

  it("takes anonymous visitors to login", async () => {
    const response = await fetch(`${server!.baseUrl}/`);
    const html = await response.text();
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    const visibleBody = (bodyMatch?.[1] ?? "").replace(
      /<script\b[^>]*>[\s\S]*?<\/script>/gi,
      "",
    );

    expect(response.status).toBe(200);
    expect(response.url).toContain("/login");
    expect(visibleBody).toContain("Entrar no Aliança");
  });

  it("returns 404 for a non-existent route", async () => {
    const response = await fetch(`${server!.baseUrl}/endereco-que-nao-existe`);
    await response.body?.cancel();

    expect(response.status).toBe(404);
  });
});
