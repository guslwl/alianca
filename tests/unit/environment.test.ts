import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { expect, it } from "vitest";
import { getAuthEnv } from "@/infra/env";
import { scripts } from "@/package.json";
import { getTestEnvironment } from "@/tests/helpers/environment";

it("refuses development databases, shared mailboxes and remote test targets", () => {
  const env = {
    TEST_RUN_ID: "0000000000000000",
    POSTGRES_DB: "alianca_test_0000000000000000",
    POSTGRES_HOST: "127.0.0.1",
    POSTGRES_PORT: "49001",
    MAILPIT_API_URL: "http://127.0.0.1:49002",
    TEST_BASE_URL: "http://127.0.0.1:49003",
  };
  expect(getTestEnvironment(env).database.database).toBe(env.POSTGRES_DB);
  for (const override of [
    { TEST_RUN_ID: "" },
    { POSTGRES_DB: "local_db" },
    { POSTGRES_HOST: "other" },
    { MAILPIT_API_URL: "http://127.0.0.1:8025" },
    { MAILPIT_API_URL: "https://other.example" },
    { TEST_BASE_URL: "https://other.example" },
  ]) {
    expect(() => getTestEnvironment({ ...env, ...override })).toThrow(
      "isolated test stack",
    );
  }
});

it("binds the development server only to loopback", () => {
  expect(scripts.dev).toBe("next dev --hostname 127.0.0.1");
});

it("matches the checked-in auth origin to the default development server", () => {
  const defaults = parseEnv(readFileSync(".env.development", "utf8"));
  const { origin } = getAuthEnv({ ...defaults, NODE_ENV: "development" });
  const hostname = scripts.dev.match(/--hostname\s+(\S+)/)?.[1];
  expect(origin).toBe(`http://${hostname}:3000`);
});
