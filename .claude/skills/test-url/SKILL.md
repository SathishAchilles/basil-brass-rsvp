---
name: test-url
description: Run the Basil & Brass browser test suite (UI, upload, replies, host decisions, accessibility, layout, real-time scheduler) against a URL in Google Chrome, then reason about every failure. Use when asked to test, smoke-test, verify, regression-check or QA a deployment or URL of this app ("test https://...", "is the preview working", "run the suite on prod").
---

# Test a deployment by URL

## Run it
```
npm run test:url -- <url> [--quick] [--headed] [--grep "<title text>"] [--no-ai]
```
- `--quick` skips the real-time scheduler checks. They take about 4 minutes, because production has no clock control. Use it for a fast UI pass; leave it off for a full verdict.
- `--headed` shows the Chrome window, if the user wants to watch.
- A protected preview needs `VERCEL_BYPASS=<secret>` in the environment. Do not create a bypass secret yourself: ask the user for one.
- The command can run longer than the Bash tool's 2-minute limit, so run it in the background and wait for it to finish.

The script:
1. preflights the URL;
2. runs `e2e-deployed/` in Google Chrome, which starts with a gate that stops the run if any real mail is sent, stamps every id it creates, and cleans up in teardown;
3. writes `test-runs/<stamp>/report.md`;
4. calls `claude -p` (read-only) to write `triage.md`.

## Then reason, do not just relay
1. Read `test-runs/<stamp>/report.md` and `triage.md`.
2. Check each verdict in `triage.md` against the evidence yourself:
   - **APP BUG**: open the code it cites (`lib/agent.ts`, `lib/core/*`) and the case rule in `TEST_CASES.md` or `rubric/criteria.json`. Reproduce it with one API call on a throwaway stamped event (`EV-PT-...`), then delete that event.
   - **TEST BUG**: show the wrong assertion, and the page snapshot that proves what the app really does.
   - **FLAKY**: rerun only that test with `--grep`. Call it flaky only if it passes on the rerun.
   - **ENVIRONMENT**: name the cause, for example the URL, Vercel protection, a stale scheduler, or a mail driver that is switched on.
3. Tests marked `test.fail` are known bugs. Report them as "still present", not as new failures.
4. Answer with:
   - the deployment verdict;
   - each real problem, with its file:line and how you confirmed it;
   - what you changed, if anything. Ask before you edit app code or deploy.

## Safety
- Never upload the shipped `public/samples/*` files or click "Run sample" on a real deployment. They carry fixed ids (EV-01...), which may belong to real events.
- If the mail-safety gate fails, stop and tell the user: that deployment sends real email.
- After the run, `GET /api/state` should hold nothing containing `EV-PT-`. If anything is left, delete it with `DELETE /api/events/<id>`.
