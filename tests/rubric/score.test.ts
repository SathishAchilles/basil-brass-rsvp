import { describe, it, expect } from "vitest";
import { score, format, fromVitest, fromPlaywright, tagsOf, type Criterion, type TestResult } from "../../scripts/rubric-score";

const C = (id: string, points: number, suites: ("unit" | "e2e")[] = ["unit"]): Criterion => ({ id, kind: "R", points, title: `criterion ${id}`, source: "case", suites });
const T = (title: string, status: TestResult["status"], suite: TestResult["suite"] = "unit"): TestResult => ({ title, status, suite });

describe("rubric scoring rule", () => {
  it("all tagged tests pass: full points", () => {
    const r = score([C("R06", 10)], [T("[R06] a", "passed"), T("[R06] b", "passed")]);
    expect(r.rows[0].earned).toBe(10);
    expect(r.total).toBe(10);
  });
  it("one failing test loses the whole criterion and is named", () => {
    const r = score([C("R09", 12)], [T("[R09] a", "passed"), T("[R09] b", "failed")]);
    expect(r.rows[0].earned).toBe(0);
    expect(r.rows[0].problems.join()).toContain("[R09] b");
  });
  it("no tagged test: zero and 'no evidence'", () => {
    const r = score([C("R02", 6)], [T("untagged", "passed")]);
    expect(r.rows[0].earned).toBe(0);
    expect(r.rows[0].problems.join()).toMatch(/no evidence/);
  });
  it("a multi-tag test counts for every tag", () => {
    const r = score([C("R10", 5), C("R11", 5)], [T("[R10][R11] sweep", "failed")]);
    expect(r.rows.map((x) => x.earned)).toEqual([0, 0]);
    expect(tagsOf("[R10][R11] sweep")).toEqual(["R10", "R11"]);
  });
  it("skipped counts as not passed", () => {
    const r = score([C("R04", 10)], [T("[R04] a", "passed"), T("[R04] b", "skipped")]);
    expect(r.rows[0].earned).toBe(0);
  });
  it("a criterion that lists a suite needs its own test in that suite, not just results from the suite", () => {
    const r = score([C("R03", 10, ["unit", "e2e"]), C("R07", 10, ["unit", "e2e"])], [T("[R03] a", "passed"), T("[R07] a", "passed"), T("[R07] b", "passed", "e2e")]);
    expect(r.rows.map((x) => x.earned)).toEqual([0, 10]);
    expect(r.rows[0].problems).toEqual(["no e2e test is tagged [R03]"]);
  });
  it("a criterion that lists a suite needs its own test in that suite, not just results from the suite", () => {
    const r = score([C("R03", 10, ["unit", "e2e"]), C("R07", 10, ["unit", "e2e"])], [T("[R03] a", "passed"), T("[R07] a", "passed"), T("[R07] b", "passed", "e2e")]);
    expect(r.rows.map((x) => x.earned)).toEqual([0, 10]);
    expect(r.rows[0].problems).toEqual(["no e2e test is tagged [R03]"]);
  });
  it("a missing suite zeroes the criteria that expect evidence from it", () => {
    const r = score([C("R01", 10, ["unit", "e2e"]), C("R04", 10)], [T("[R01] a", "passed"), T("[R04] a", "passed")], ["e2e"]);
    expect(r.rows.map((x) => x.earned)).toEqual([0, 10]);
    expect(format(r)).toMatch(/Suites with no results: e2e/);
    expect(format(r)).toMatch(/Total: 10 \/ 20/);
  });
});

describe("report parsing", () => {
  it("reads Vitest JSON", () => {
    const r = fromVitest({ testResults: [{ assertionResults: [{ fullName: "x [R01] a", status: "passed" }, { fullName: "[R02] b", status: "pending" }] }] });
    expect(r).toEqual([T("x [R01] a", "passed"), T("[R02] b", "skipped")]);
  });
  it("reads nested Playwright JSON", () => {
    const r = fromPlaywright({
      suites: [{ title: "a.spec.ts", specs: [{ title: "[R01] top", tests: [{ results: [{ status: "passed" }] }] }],
        suites: [{ title: "group", specs: [{ title: "[R08] inner", tests: [{ results: [{ status: "failed" }, { status: "timedOut" }] }] }, { title: "[R09] not run", tests: [{ results: [] }] }] }] }],
    });
    expect(r).toEqual([
      T("a.spec.ts > [R01] top", "passed", "e2e"),
      T("a.spec.ts > group > [R08] inner", "failed", "e2e"),
      T("a.spec.ts > group > [R09] not run", "skipped", "e2e"),
    ]);
  });
});
