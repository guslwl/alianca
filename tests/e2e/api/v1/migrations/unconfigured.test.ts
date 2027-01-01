import { beforeAll, expect, it } from "vitest";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer("withoutMigrationSecret");
}, TEST_SERVER_HOOK_TIMEOUT_MS);

it.each([
  ["GET", ""],
  ["POST", ""],
  ["GET", "Bearer unconfigured"],
  ["POST", "Bearer unconfigured"],
])(
  "returns a non-cacheable 503 for %s (%s) without a server secret",
  async (method, authorization) => {
    const response = await fetch(`${server.baseUrl}/api/v1/migrations`, {
      method,
      headers: authorization ? { authorization } : {},
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ error: "Migrations unavailable." });
  },
);
