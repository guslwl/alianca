import { describe, expect, it } from "vitest";
import { getAuthEnv } from "@/infra/env";
import { ServiceError } from "@/infra/errors";
import { getClientIp } from "@/infra/controller";

const production = {
  NODE_ENV: "production",
  APP_URL: "https://alianca.example",
  EMAIL_FROM: "Aliança <avisos@alianca.example>",
  RESEND_API_KEY: "test-only",
};
const local = {
  NODE_ENV: "development",
  APP_URL: "http://localhost:3000",
  EMAIL_FROM: "avisos@alianca.local",
  EMAIL_SMTP_HOST: "localhost",
  EMAIL_SMTP_PORT: "1025",
};

describe("auth configuration", () => {
  it("requires HTTPS and Resend on deployments", () => {
    expect(getAuthEnv(production)).toMatchObject({
      origin: production.APP_URL,
      transport: { kind: "resend" },
    });
    for (const override of [
      { APP_URL: "http://alianca.example" },
      { APP_URL: "invalid" },
      { APP_URL: "https://localhost" },
      { APP_URL: "https://alianca.example/path" },
      { EMAIL_SMTP_HOST: "localhost" },
      { EMAIL_SMTP_PORT: "1025" },
      { RESEND_API_KEY: "" },
      { EMAIL_FROM: "" },
    ]) {
      expect(() => getAuthEnv({ ...production, ...override })).toThrow(
        ServiceError,
      );
    }
  });

  it("restricts SMTP and HTTP to local development and the isolated test runner", () => {
    expect(getAuthEnv(local).transport).toEqual({
      kind: "smtp",
      host: "localhost",
      port: 1025,
    });
    const runner = {
      ...local,
      NODE_ENV: "production",
      APP_ENV: "test",
      TEST_RUN_ID: "0123456789abcdef",
    };
    expect(getAuthEnv(runner).transport.kind).toBe("smtp");
    for (const bad of [
      { ...runner, TEST_RUN_ID: "" },
      { ...runner, VERCEL: "1" },
      { ...local, NODE_ENV: "production" },
      { ...local, EMAIL_SMTP_HOST: "external.example" },
      { ...local, APP_URL: "http://external.example" },
      { ...local, RESEND_API_KEY: "conflicting" },
    ]) {
      expect(() => getAuthEnv(bad)).toThrow(ServiceError);
    }
  });
});

describe("client IP trust boundary", () => {
  const request = (ip?: string) =>
    new Request(production.APP_URL, {
      headers: {
        "x-forwarded-for": "203.0.113.23",
        "x-real-ip": "198.51.100.8",
        ...(ip ? { "x-vercel-forwarded-for": ip } : {}),
      },
    });
  it("ignores forwarded addresses on direct connections", () => {
    expect(getClientIp(request("192.0.2.1"), false)).toBe("direct");
  });
  it("accepts a single validated edge IP and normalizes IPv6", () => {
    expect(getClientIp(request("192.0.2.1"), true)).toBe("192.0.2.1");
    expect(getClientIp(request("2001:0DB8:0:0:0:0:0:1"), true)).toBe(
      "2001:db8::1",
    );
    for (const value of [
      undefined,
      "not-an-ip",
      "192.0.2.1, 192.0.2.2",
      "fe80::1%eth0",
    ]) {
      expect(getClientIp(request(value), true)).toBe("unknown");
    }
  });
});
