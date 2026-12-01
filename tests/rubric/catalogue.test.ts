import { describe, it, expect } from "vitest";
import data from "../../rubric/criteria.json";

describe("rubric catalogue", () => {
  it("has R01..R12 exactly once each, worth 100 points in total", () => {
    const ids = data.criteria.map((c) => c.id);
    expect(ids).toEqual(Array.from({ length: 12 }, (_, i) => `R${String(i + 1).padStart(2, "0")}`));
    expect(data.criteria.reduce((t, c) => t + c.points, 0)).toBe(100);
  });
  it("every criterion has a kind, a title, a source and at least one evidence suite", () => {
    for (const c of data.criteria) {
      expect(["R", "D"]).toContain(c.kind);
      expect(c.title.length).toBeGreaterThan(10);
      expect(c.source.length).toBeGreaterThan(10);
      expect(c.suites.length).toBeGreaterThan(0);
      // Every criterion is proven both by the agent's unit tests and through the browser.
      expect([...c.suites].sort()).toEqual(["e2e", "unit"]);
    }
  });
});
