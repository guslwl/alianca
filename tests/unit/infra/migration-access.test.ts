import { expect, it } from "vitest";
import { migrationAccess } from "@/infra/migration-access";

function request(host = "localhost:3000", origin = "http://localhost:3000") {
  return new Request("http://localhost:3000/api/v1/migrations", {
    headers: { host, origin },
  });
}

it("fails closed without a secret on deployments and production builds", () => {
  for (const env of [
    {},
    { NODE_ENV: "production", MIGRATIONS_SECRET: "   " },
    {
      NODE_ENV: "production",
      APP_ENV: "test",
      TEST_RUN_ID: "0123456789abcdef",
    },
    { NODE_ENV: "development", VERCEL: "1" },
  ]) {
    expect(migrationAccess(request(), env)).toBe("unavailable");
  }
});

it("limits secretless development to local hosts and matching browser origins", () => {
  const dev = { NODE_ENV: "development" };
  expect(migrationAccess(request(), dev)).toBe("allowed");
  expect(
    migrationAccess(request("example.org", "https://example.org"), dev),
  ).toBe("unavailable");
  expect(
    migrationAccess(request("localhost:3000", "https://example.org"), dev),
  ).toBe("unavailable");
  expect(
    migrationAccess(request(), { ...dev, MIGRATIONS_SECRET: "configured" }),
  ).toBe("unauthorized");
});
