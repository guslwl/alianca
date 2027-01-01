import { describe, expect, it } from "vitest";
import { getCyclePhase } from "@/models/cycle";

describe("models/cycle getCyclePhase", () => {
  const cycle = {
    opens_at: new Date("2027-01-08T21:00:00.000Z"),
    closes_at: new Date("2027-01-11T03:00:00.000Z"),
    grace_ends_at: new Date("2027-01-12T03:00:00.000Z"),
  };

  it("derives scheduled, open, grace, and closed phases across exact boundaries", () => {
    expect(getCyclePhase(cycle, new Date(cycle.opens_at.getTime() - 1))).toBe(
      "scheduled",
    );
    expect(getCyclePhase(cycle, cycle.opens_at)).toBe("open");
    expect(getCyclePhase(cycle, new Date(cycle.closes_at.getTime() - 1))).toBe(
      "open",
    );
    expect(getCyclePhase(cycle, cycle.closes_at)).toBe("grace");
    expect(
      getCyclePhase(cycle, new Date(cycle.grace_ends_at.getTime() - 1)),
    ).toBe("grace");
    expect(getCyclePhase(cycle, cycle.grace_ends_at)).toBe("closed");
  });
});
