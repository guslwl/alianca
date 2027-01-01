import { describe, expect, it } from "vitest";
import { normalizeDatabaseUrl } from "@/infra/database";

function getThrownError(fn: () => unknown): Error {
  try {
    fn();
  } catch (error) {
    return error as Error;
  }

  throw new Error("Expected function to throw.");
}

describe("normalizeDatabaseUrl", () => {
  it("trims surrounding whitespace from a valid postgresql URL", () => {
    expect(
      normalizeDatabaseUrl(
        "  postgresql://user:pass@db.example.com:5432/mydb?sslmode=require  \n",
      ),
    ).toBe("postgresql://user:pass@db.example.com:5432/mydb?sslmode=require");
  });

  it("accepts the postgres:// scheme", () => {
    expect(
      normalizeDatabaseUrl("postgres://user:pass@db.example.com:5432/mydb"),
    ).toBe("postgres://user:pass@db.example.com:5432/mydb");
  });

  it("rejects values wrapped in quotes without leaking credentials", () => {
    expect(() =>
      normalizeDatabaseUrl(
        '"postgresql://user:supersecret@db.example.com/mydb"',
      ),
    ).toThrow(/must not be wrapped in quotes/);

    const error = getThrownError(() =>
      normalizeDatabaseUrl(
        "'postgresql://user:supersecret@db.example.com/mydb'",
      ),
    );
    expect(error.message).toMatch(/must not be wrapped in quotes/);
    expect(error.message).not.toContain("supersecret");
  });

  it("rejects values prefixed with psql", () => {
    expect(() =>
      normalizeDatabaseUrl(
        "psql 'postgresql://user:supersecret@db.example.com/mydb'",
      ),
    ).toThrow(/remove the leading 'psql' command/);
  });

  it("rejects values prefixed with DATABASE_URL=", () => {
    expect(() =>
      normalizeDatabaseUrl(
        "DATABASE_URL=postgresql://user:supersecret@db.example.com/mydb",
      ),
    ).toThrow(/remove the leading 'DATABASE_URL=' prefix/);
  });

  it("rejects values missing a postgres scheme", () => {
    expect(() => normalizeDatabaseUrl("db.example.com:5432/mydb")).toThrow(
      /must start with postgres:\/\/ or postgresql:\/\//,
    );
  });

  it("rejects malformed URLs without leaking credentials", () => {
    expect(() =>
      normalizeDatabaseUrl("postgresql://user:bad:pass@host:notaport/mydb"),
    ).toThrow(/malformed URL/);

    const error = getThrownError(() =>
      normalizeDatabaseUrl("postgresql://user:supersecret@host:notaport/mydb"),
    );
    expect(error.message).toMatch(/malformed URL/);
    expect(error.message).not.toContain("supersecret");
  });
});
