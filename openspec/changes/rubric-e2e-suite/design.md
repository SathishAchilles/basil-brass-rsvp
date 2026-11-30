# Design

## Context

See proposal.md for why. The shape of the current code drives the approach:

- `lib/core/*` is pure and already covered by 77 Vitest tests (`tests/*.test.ts`).
- `lib/agent.ts` holds every case rule that matters for grading and talks to four things directly: `q()` from `lib/db.ts` (Neon's HTTP driver, `neon(url).query(text, params)`), `Date.now()`, `fetch` to Gemini via `lib/ai.ts` (`ask()`, hardcoded `https://generativelanguage.googleapis.com/v1beta/models/...`), and `lib/email.ts` (writes to the `messages` table; `flushOutbox` marks rows `not_delivered` when `RESEND_API_KEY` is unset).
- Correctness relies on Postgres semantics: `UPDATE … RETURNING` claims, `ON CONFLICT DO NOTHING`, `serial`, `jsonb`, `float8` timestamps. Neon's HTTP driver cannot reach a plain Postgres, so tests need a different driver behind `q()`.
- The dashboard (`app/page.tsx`) has no `data-testid` attributes; tabs and buttons are plain `<button>` elements with visible text (`Upload`, `Mail threads`, `Host alerts`, `Headcount`, `Send reply as guest`, `Run sample`, `Accept`).

## Goals / Non-Goals

**Goals:**
- Exercise `lib/agent.ts` with real SQL and its real state transitions, entirely offline and deterministically.
- Run the real Next.js app in Playwright with the same offline seams.
- Produce a score from test results, so rubric evidence and the tests are the same thing.

**Non-Goals:**
- Testing Gemini's reading quality. Gemini output is scripted; the suite checks what the agent does with a reading.
- Fixing product gaps the rubric finds (escalation subject prefix, two-hour window). They stay as lost points for a follow-up change.
- Testing Resend delivery or the external cron pinger.
- CI wiring. The command runs locally; CI can call it later.

## Decisions

### D1. PGlite behind `q()`, chosen by `DB_DRIVER=pglite`
`lib/db.ts` gets a small driver interface `{ query(text, params): Promise<Row[]> }`. Neon stays the default. With `DB_DRIVER=pglite` it lazily creates one `PGlite()` (in-memory) stored on `globalThis.__bbPglite` so Next dev hot reloads and multiple route bundles share one database. PGlite's `query(text, params)` accepts the same `$1` placeholders and returns `{ rows }`. Export `resetDbForTests()` which runs `TRUNCATE events, guests, messages, alerts, upload_log RESTART IDENTITY` (cheaper than recreating PGlite, which takes ~0.5 s).
- Alternatives: Docker Postgres or the local Supabase stack (needs Docker running, plus a second driver anyway because Neon HTTP cannot connect to it); mocking `q()` with fake data (loses the claim-based safety the rubric checks); Neon branch per run (needs network and secrets).
- `next.config.mjs` adds `serverExternalPackages: ["@electric-sql/pglite"]` so Next does not try to bundle its WASM.

### D2. Clock: Vitest fakes `Date` only
Unit tests use `vi.useFakeTimers({ toFake: ["Date"] })` and `vi.setSystemTime()`. Only `Date` is faked so PGlite's internal timers and `AbortSignal.timeout` keep working. A helper `advance(minutes)` moves the system time and calls `tick({ flush: false })`.
- Playwright cannot fake the server clock, so it uses D4.

### D3. Gemini: one shared script, two transports
`lib/ai.ts` reads `GEMINI_BASE_URL` (default `https://generativelanguage.googleapis.com`) and builds `${base}/v1beta/models/${model}:generateContent`. A shared module `tests/support/geminiScript.ts` exports `respond(requestBody) → responseBody`:
- Reply reading: finds the text inside `<guest_reply>…</guest_reply>` and looks it up in a table of exact phrases → `ReplyReading` JSON (e.g. `"Yes, coming with my wife, she's veg"` → yes, 1 plus-one stated, veg/veg). An unknown phrase returns `status: "unclear"`, so missing script entries fail loudly in assertions instead of silently passing.
- Dietary grouping: returns the `fallbackCategories()` mapping for each input, so counts are deterministic.
- Clarification draft: returns a fixed body.
Unit tests install it with `vi.stubGlobal("fetch", …)`; Playwright starts it as a tiny `node:http` server on port 3319 from `e2e/fake-gemini.ts` (started by Playwright's `webServer` array). A special phrase `__GEMINI_500__` makes the fake return HTTP 500 to prove the fallback reader (R12).
- Alternative: leave `GEMINI_API_KEY` unset and use the keyword fallback. Rejected (user decision): it would only test the fallback path, not the normal one.

### D4. `POST /api/test/advance` for Playwright time travel
`app/api/test/advance/route.ts` returns 404 unless `process.env.ENABLE_TEST_ROUTES === "1"`. Body `{ eventId, minutes }`. It subtracts `minutes * 60000` from `events.started_at`, `events.close_at` and from the guest timestamps `last_chase_at`, `reminder1_at`, `clear_at`, `last_reply_at` (non-null only) for that event, then runs `tick({ flush: true })` and returns its result. Shifting stored times back is equivalent to moving the clock forward and keeps the app's `Date.now()` untouched. Relative reply order is preserved because all stored times move together.
- Alternative: a server-side fake clock module (`now()` injected everywhere). More invasive; rejected for this change.

### D5. Tagging and the rubric runner
- Criteria live in `rubric/criteria.json` (`id`, `kind`, `title`, `points`, `source`, `suites`). `suites` lists where a criterion expects evidence (`unit`, `e2e`), so a suite that produces no results zeroes exactly the criteria that depend on it.
- Tests put tags at the start of their title: `it("[R04] declined guest never gets a reminder", …)`. Playwright: `test("[R01][R10] rejected file …", …)`.
- `scripts/rubric.ts` (run with `tsx`):
  1. Runs `vitest run --reporter=json --outputFile=.rubric/vitest.json` and `playwright test --reporter=json` (Playwright writes to `.rubric/playwright.json` via `PLAYWRIGHT_JSON_OUTPUT_NAME`). Each run's exit code is ignored; only the files matter.
  2. Flattens both into `{ title, status }` (Vitest: `testResults[].assertionResults[]` with `fullName`, `status`; Playwright: walk `suites[].specs[].tests[].results[]`, use the last result's `status`, title = spec title).
  3. Extracts tags with `/\[(R\d{2})\]/g`; applies the scoring rule from the spec; prints the table; honours `--min`.
- `.rubric/` is gitignored.

### D6. Where each criterion gets its evidence

| Criterion | Unit (`tests/agent/*`, `tests/*`) | Playwright (`e2e/*`) |
|---|---|---|
| R01 rejected file | each bad sample → zero guest messages, `File rejected` to host when a host email exists | upload `bad_many_errors.xlsx` → errors shown, Mail threads has no guest mail |
| R02 invitation | one `invitation` per guest; body mentions attending, bringing anyone, dietary | invitations visible after `Run sample` |
| R03 timing | reminder 1 at gap, 2 at 2×gap, none after; none at/after close; **window > 120 min rejected or warned** (expected to fail today) | — |
| R04 never re-email | decline / stop → no reminder, no ack, no seat/waitlist mail, nothing after late reply | — |
| R05 clarification | maybe → exactly one `clarification`; second maybe → none; close → `NO_REPLY` or `DECLINED` | — |
| R06 capacity | seated seats ≤ capacity across generated scenarios; plus-ones counted | — |
| R07 priority + waitlist | late-replying VIP seated over early non-VIP; reply order; `waitlist_notice` sent | waitlist sample → `WAITLISTED` line and notice in thread |
| R08 VIP escalation | silent VIP → not counted, `escalation` mail to host at close, subject contains `ESCALATION [Gxxx]` | `Host alerts` shows the escalation |
| R09 final headcount | exactly one `final_headcount` after repeated close/tick; exact lines, total, dietary | Headcount tab / host inbox shows the exact body |
| R10 subject prefix | sweep all outbound subjects in a full scenario start with `[EV-xx]` (**expected to fail today**: `lib/templates.ts:144`) | — |
| R11 no caterer | sweep: every `to_addr` ∈ guest emails ∪ {host} | — |
| R12 robustness | injection text read as data (agent never seats more than the reading); Gemini 500 → fallback; concurrent `closeEvent`/`tick` → no duplicate mail | — |

Existing tests get tags where they already prove a criterion: `tests/validation.test.ts` → R01, `tests/seating.test.ts` → R06/R07, `tests/rest.test.ts` "final headcount format" → R09, "scheduling" → R03.

### D7. Expected first score
With the gaps left unfixed, R03 (two-hour window) and R10 (escalation subject) are expected to fail: **85 / 100**. The apply phase must confirm the real first score and record it in the README section; any other failing criterion is a real finding to report, not something to adjust the tests around.

## Risks / Trade-offs

- [PGlite differs from Neon Postgres in edge cases] → the schema uses only core types and statements; a unit test runs `ensureSchema()` plus every agent path, so any incompatibility fails loudly.
- [Next dev may load PGlite in more than one module instance] → singleton on `globalThis`; Playwright uses `workers: 1` and one server.
- [Next 16 / Turbopack may still try to bundle the PGlite WASM] → `serverExternalPackages`; if `next dev` still fails, fall back to `next build && next start` with `ENABLE_TEST_ROUTES=1` (`next start` sets `NODE_ENV=production`, so the route guard checks only the explicit flag).
- [The dashboard polls `/api/tick` every 15 s, which could close an event mid-test] → harmless: tick only acts on due work, and tests advance time explicitly; assertions use `expect.poll`/auto-waiting.
- [Scripted Gemini hides misreadings by the real model] → accepted; out of scope (Non-Goals). The rubric scores the agent's rules, not the model.
- [Text-based selectors break when copy changes] → selectors use role + visible name; adding `data-testid` is left for later to keep app edits minimal.
- [A test author could "fix" a lost criterion by loosening a test] → criteria sources are cited in `rubric/criteria.json`; tests assert the case wording, and D7 forbids adjusting tests to the build.
