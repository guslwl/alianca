import { describe, expect, it, vi } from "vitest";

vi.mock("@/infra/database", () => ({
  default: {},
}));

describe("CI check verification", () => {
  it("fails ESLint on unused variable and Vitest on unexecuted expect", () => {
    const unusedVariable = "never read";
    const items: number[] = [];

    for (const item of items) {
      expect(item).toBe(1);
    }
  });
});
