import { describe, expect, it } from "vitest";
import { cronAccess } from "@/infra/cron-access";

function makeRequest(authorization?: string) {
  const headers = new Headers();
  if (authorization !== undefined) {
    headers.set("authorization", authorization);
  }
  return new Request("http://127.0.0.1:3000/api/v1/cron/tick", {
    method: "POST",
    headers,
  });
}

describe("cronAccess", () => {
  it("returns unavailable when CRON_SECRET is missing or blank", () => {
    for (const env of [
      {},
      { CRON_SECRET: undefined },
      { CRON_SECRET: "" },
      { CRON_SECRET: "   \t\n  " },
    ]) {
      expect(cronAccess(makeRequest("Bearer secret"), env)).toBe("unavailable");
      expect(cronAccess(makeRequest(), env)).toBe("unavailable");
    }
  });

  it("returns unauthorized for missing, wrong, malformed, or non-Bearer headers", () => {
    const env = { CRON_SECRET: "super-secret-value" };
    for (const header of [
      undefined,
      "",
      "   ",
      "super-secret-value",
      "Basic super-secret-value",
      "Token super-secret-value",
      "Bearer",
      "Bearer ",
      "Bearer wrong",
      "Bearer super-secret-valu",
      "Bearer super-secret-value-extra",
      "Bearer super-secret-value extra-token",
    ]) {
      expect(cronAccess(makeRequest(header), env)).toBe("unauthorized");
    }
  });

  it("returns allowed for a matching Bearer secret, case-insensitively on the prefix", () => {
    const env = { CRON_SECRET: "  super-secret-value  " };
    expect(cronAccess(makeRequest("Bearer super-secret-value"), env)).toBe(
      "allowed",
    );
    expect(cronAccess(makeRequest("bearer super-secret-value"), env)).toBe(
      "allowed",
    );
    expect(cronAccess(makeRequest("BEARER   super-secret-value"), env)).toBe(
      "allowed",
    );
  });

  it("handles differing-length secrets without throwing", () => {
    const env = { CRON_SECRET: "short" };
    expect(cronAccess(makeRequest("Bearer " + "x".repeat(256)), env)).toBe(
      "unauthorized",
    );
    expect(cronAccess(makeRequest("Bearer s"), env)).toBe("unauthorized");
    expect(cronAccess(makeRequest("Bearer short"), env)).toBe("allowed");
  });
});
