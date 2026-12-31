import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

interface StatusResponse {
  updated_at: string;
  dependencies: {
    database: {
      version: string;
      max_connections: number;
      opened_connections: number;
    };
  };
}

describe("GET /api/v1/status", () => {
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

  it("returns 200 with current timestamp and live PostgreSQL metrics", async () => {
    const beforeRequestMs = Date.now();
    const response = await fetch(`${server!.baseUrl}/api/v1/status`);
    const afterRequestMs = Date.now();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const body = (await response.json()) as StatusResponse;

    const parsedUpdatedAt = new Date(body.updated_at);
    expect(parsedUpdatedAt.toISOString()).toBe(body.updated_at);
    expect(parsedUpdatedAt.getTime()).toBeGreaterThanOrEqual(
      beforeRequestMs - 1_000,
    );
    expect(parsedUpdatedAt.getTime()).toBeLessThanOrEqual(
      afterRequestMs + 1_000,
    );

    expect(body.dependencies.database.version).toBe("19.0");
    expect(body.dependencies.database.max_connections).toBe(100);
    expect(body.dependencies.database.opened_connections).toBe(1);
  });

  it("closes database connections between requests without leaking", async () => {
    const response = await fetch(`${server!.baseUrl}/api/v1/status`);
    expect(response.status).toBe(200);

    const body = (await response.json()) as StatusResponse;
    expect(body.dependencies.database.opened_connections).toBe(1);
  });
});
