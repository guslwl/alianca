import {
  fetchMigrations,
  migrateTestDatabase,
} from "@/tests/helpers/migrations";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { queryTestDatabase } from "@/tests/helpers/database";
import {
  startTestServer,
  TEST_SERVER_HOOK_TIMEOUT_MS,
  type TestServer,
} from "@/tests/helpers/server";

interface MigrationResponseItem {
  path: string;
  name: string;
  timestamp: number;
}

const MIGRATIONS_DIR = path.resolve(process.cwd(), "infra", "migrations");
const TEST_MIGRATION_TIMESTAMP = 9999999999001;
const TEST_MIGRATION_NAME = `${TEST_MIGRATION_TIMESTAMP}_e2e_get_pending_check`;
const TEST_MIGRATION_FILE = path.join(
  MIGRATIONS_DIR,
  `${TEST_MIGRATION_NAME}.ts`,
);
const TEST_TABLE_NAME = "_e2e_migration_get_check";

describe("GET /api/v1/migrations", () => {
  let server: TestServer | undefined;

  beforeAll(async () => {
    server = await startTestServer();
    await migrateTestDatabase(server.baseUrl);
  }, TEST_SERVER_HOOK_TIMEOUT_MS);

  afterEach(async () => {
    if (fs.existsSync(TEST_MIGRATION_FILE)) {
      fs.unlinkSync(TEST_MIGRATION_FILE);
    }

    await queryTestDatabase(`DROP TABLE IF EXISTS ${TEST_TABLE_NAME};`);
    const tableCheck = await queryTestDatabase<{ regclass: string | null }>(
      "SELECT to_regclass('public.pgmigrations')::text AS regclass;",
    );
    if (tableCheck.rows[0]?.regclass) {
      await queryTestDatabase(
        "DELETE FROM public.pgmigrations WHERE name = $1;",
        [TEST_MIGRATION_NAME],
      );
    }
  });

  afterAll(async () => {
    if (server) {
      await server.stop();
      server = undefined;
    }
  });

  it.each(["", "Basic invalid", "Bearer wrong", "Bearer " + "x".repeat(64)])(
    "rejects invalid authorization (%s)",
    async (authorization) => {
      const response = await fetch(`${server!.baseUrl}/api/v1/migrations`, {
        method: "GET",
        headers: authorization ? { authorization } : {},
      });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({ error: "Unauthorized." });
    },
  );

  it("returns 200 with an empty array when there are no pending migrations", async () => {
    const response = await fetchMigrations(server!.baseUrl, "GET");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-type")).toContain("application/json");

    const body = (await response.json()) as MigrationResponseItem[];
    expect(body).toEqual([]);
  });

  it("lists pending migrations without executing them", async () => {
    fs.writeFileSync(
      TEST_MIGRATION_FILE,
      `import type { MigrationBuilder } from "node-pg-migrate";\n\nexport async function up(pgm: MigrationBuilder): Promise<void> {\n  pgm.createTable("${TEST_TABLE_NAME}", { id: { type: "integer", primaryKey: true } });\n}\n`,
      "utf8",
    );

    const response = await fetchMigrations(server!.baseUrl, "GET");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const body = (await response.json()) as MigrationResponseItem[];
    expect(body).toEqual([
      {
        path: `infra/migrations/${TEST_MIGRATION_NAME}.ts`,
        name: TEST_MIGRATION_NAME,
        timestamp: TEST_MIGRATION_TIMESTAMP,
      },
    ]);

    const tableCheck = await queryTestDatabase<{ regclass: string | null }>(
      "SELECT to_regclass($1)::text AS regclass;",
      [`public.${TEST_TABLE_NAME}`],
    );
    expect(tableCheck.rows[0]?.regclass).toBeNull();
  });

  it("closes database connections between requests without leaking", async () => {
    const response = await fetchMigrations(server!.baseUrl, "GET");
    await response.body?.cancel();
    expect(response.status).toBe(200);

    const statusResponse = await fetch(`${server!.baseUrl}/api/v1/status`);
    const statusBody = (await statusResponse.json()) as {
      dependencies: { database: { opened_connections: number } };
    };
    expect(statusBody.dependencies.database.opened_connections).toBe(1);
  });
});
