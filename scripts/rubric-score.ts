// Pure scoring for the case rubric. No I/O, so it can be unit tested.

export type Suite = "unit" | "e2e";
export interface Criterion {
  id: string;
  kind: "R" | "D";
  points: number;
  title: string;
  source: string;
  suites: Suite[];
}
export interface TestResult {
  title: string;
  status: "passed" | "failed" | "skipped";
  suite: Suite;
}
export interface CriterionScore {
  criterion: Criterion;
  earned: number;
  passed: number;
  total: number;
  /** Failing or skipped test titles, plus a note when evidence is missing. */
  problems: string[];
}
export interface Report {
  rows: CriterionScore[];
  total: number;
  possible: number;
  missingSuites: Suite[];
}

const TAG = /\[(R\d{2})\]/g;
export const tagsOf = (title: string) => [...new Set([...title.matchAll(TAG)].map((m) => m[1]))];

/**
 * A criterion earns its points only if it has at least one tagged test, every tagged test passed,
 * every suite it expects evidence from produced results, and each of those suites has at least one
 * passing test tagged with it (so "unit + e2e" means the criterion is proven both ways).
 */
export function score(criteria: Criterion[], results: TestResult[], missingSuites: Suite[] = []): Report {
  const rows = criteria.map((c): CriterionScore => {
    const mine = results.filter((r) => tagsOf(r.title).includes(c.id));
    const problems: string[] = [];
    for (const s of c.suites) if (missingSuites.includes(s)) problems.push(`no results from the ${s} suite`);
    if (mine.length === 0) problems.push("no evidence: no test is tagged " + `[${c.id}]`);
    else for (const s of c.suites) if (!missingSuites.includes(s) && !mine.some((r) => r.suite === s)) problems.push(`no ${s} test is tagged [${c.id}]`);
    for (const r of mine) if (r.status !== "passed") problems.push(`${r.status.toUpperCase()} (${r.suite}): ${r.title}`);
    const passed = mine.filter((r) => r.status === "passed").length;
    return { criterion: c, earned: problems.length === 0 ? c.points : 0, passed, total: mine.length, problems };
  });
  return {
    rows,
    total: rows.reduce((t, r) => t + r.earned, 0),
    possible: criteria.reduce((t, c) => t + c.points, 0),
    missingSuites,
  };
}

const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n));

export function format(report: Report): string {
  const out: string[] = [];
  out.push(`${pad("ID", 4)} ${pad("K", 2)}${pad("Criterion", 72)} ${pad("Points", 8)} Tests`);
  out.push("-".repeat(98));
  for (const r of report.rows) {
    const c = r.criterion;
    out.push(`${pad(c.id, 4)} ${pad(c.kind, 2)}${pad(c.title, 72)} ${pad(`${r.earned}/${c.points}`, 8)} ${r.passed}/${r.total} passed`);
  }
  out.push("-".repeat(98));
  out.push(`Total: ${report.total} / ${report.possible}`);
  if (report.missingSuites.length) out.push(`Suites with no results: ${report.missingSuites.join(", ")}`);
  const lost = report.rows.filter((r) => r.earned === 0);
  if (lost.length) {
    out.push("");
    out.push("Lost criteria:");
    for (const r of lost) {
      out.push(`  ${r.criterion.id} (${r.criterion.points} pts) ${r.criterion.title}`);
      for (const p of r.problems) out.push(`    - ${p}`);
    }
  }
  return out.join("\n");
}

/** Flatten a Vitest JSON report. */
export function fromVitest(json: unknown): TestResult[] {
  const j = json as { testResults?: { assertionResults?: { fullName?: string; title?: string; status?: string }[] }[] };
  return (j.testResults ?? []).flatMap((f) =>
    (f.assertionResults ?? []).map((a) => ({
      title: a.fullName ?? a.title ?? "",
      status: a.status === "passed" ? "passed" : a.status === "failed" ? "failed" : "skipped",
      suite: "unit" as const,
    })),
  );
}

type PwSuite = { title?: string; suites?: PwSuite[]; specs?: { title: string; tests?: { results?: { status?: string }[] }[] }[] };
/** Flatten a Playwright JSON report. A spec passes only if its last result in every project passed. */
export function fromPlaywright(json: unknown): TestResult[] {
  const out: TestResult[] = [];
  const walk = (s: PwSuite, prefix: string[]) => {
    const path = s.title ? [...prefix, s.title] : prefix;
    for (const spec of s.specs ?? []) {
      const statuses = (spec.tests ?? []).map((t) => t.results?.at(-1)?.status ?? "skipped");
      const status = statuses.length && statuses.every((x) => x === "passed") ? "passed" : statuses.some((x) => x === "failed" || x === "timedOut" || x === "interrupted") ? "failed" : "skipped";
      out.push({ title: [...path, spec.title].join(" > "), status, suite: "e2e" });
    }
    for (const child of s.suites ?? []) walk(child, path);
  };
  for (const s of (json as { suites?: PwSuite[] }).suites ?? []) walk(s, []);
  return out;
}
