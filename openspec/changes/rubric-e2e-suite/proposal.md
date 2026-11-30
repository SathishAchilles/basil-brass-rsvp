# Proposal

## Why

The Basil & Brass RSVP agent is graded against a written case (MESA T2 mid-term build), but nothing today proves the build meets it. The 77 existing tests cover only the pure helpers in `lib/core/*`; the state machine in `lib/agent.ts` (reminder caps, never re-emailing decliners, one clarification, VIP escalation, a single Final headcount, never contacting the caterer) and the dashboard have no automated checks, and `scripts/e2e.ts` needs live Neon + Gemini and asserts nothing. We want one command that runs the whole system end to end, without network access, and turns the case into a score out of 100.

## What Changes

- Add a case-grounded rubric: 12 criteria worth 100 points, each tied to a sentence of the case (`[R]` required) or to a builder design choice (`[D]`), kept in one machine-readable catalogue.
- Add an end-to-end unit suite (Vitest) that drives `lib/agent.ts` through upload → replies → reminders → close → host decisions against an in-process Postgres (PGlite), a fake clock, a scripted Gemini, and the stored outbox.
- Add a Playwright suite that runs the real Next.js app (on PGlite, with a fake Gemini HTTP server) and covers the host's journey: upload a sample, reply as guests in Mail threads, close the window, read the Final headcount, escalation and waitlist mail, and a rejected-file journey.
- Add test seams to the app, all inert in production: a database driver switch (`DB_DRIVER=pglite`), a configurable Gemini base URL (`GEMINI_BASE_URL`), and a guarded test-only route that moves the event clock forward (`ENABLE_TEST_ROUTES=1`).
- Tag every rubric-bearing test with its criterion id (`[R01]`..`[R12]`); tag the existing `lib/core` tests where they already prove a criterion.
- Add `npm run rubric`, which runs both suites with JSON reporters and prints a per-criterion score table, the total out of 100, and the failing tests behind each lost criterion.
- No product behaviour is fixed in this change. Known gaps (escalation subject lacks the `[EV-xx]` prefix; a window longer than two hours is accepted silently) are expected to show as lost points.

## Capabilities

### New Capabilities
- `rubric-scoring`: the case rubric catalogue, how tests attach evidence to criteria, and how `npm run rubric` computes and reports the score.
- `e2e-test-harness`: the test-only seams (database driver, Gemini endpoint, clock advance route) that let the real app run end to end offline, and the guarantees that they stay off in production.

### Modified Capabilities
<!-- none: no existing specs in this project, and no product requirement changes -->

## Impact

- Code: `lib/db.ts` (driver switch), `lib/ai.ts` (base URL from env), new `app/api/test/advance/route.ts`, `next.config.mjs` (`serverExternalPackages` for PGlite).
- Tests: new `tests/agent/*.test.ts`, `tests/support/*`, `e2e/*.spec.ts`, `playwright.config.ts`; existing `tests/*.test.ts` titles gain criterion tags.
- Scripts: new `scripts/rubric.ts`, `rubric/criteria.json`; `package.json` scripts `test:agent`, `test:e2e`, `rubric`.
- Dependencies (dev): `@electric-sql/pglite`, `@playwright/test`. Production runtime is unchanged when the new env vars are unset.
- Docs: README gains a "Rubric and tests" section.
