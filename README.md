# Basil & Brass RSVP Agent

A web app for an events agency. A host uploads one Excel file per event. An agent then:

1. emails every guest (invitation), chases silent guests (max 2 reminders, one gap apart),
2. reads free-text replies with Gemini (yes / no / maybe / unclear / stop), sends one clarification for a "maybe",
3. enforces the venue capacity (plus-ones take seats, VIPs first, parties waitlisted whole),
4. escalates VIP problems and odd replies to the host,
5. when the RSVP window closes, emails the host **one** `[EV-xx] Final headcount` message.

The system never emails the caterer. The dashboard shows a tally and a "ready to send" status for the planner to forward by hand.

## How the dashboard is organised

Event-first. A sidebar holds **New event**, **Events**, **Needs attention** (with a count of open decisions), **Uploads**, the list of your events with time left, and the backend scheduler's heartbeat.

* **New event**: drop the .xlsx or run a sample. A valid file opens the new event's page straight away; a rejected file stays here with every problem listed.
* **Event page** (`#/event/EV-01/seating`): a header with the name, ID, close time, host and settings; a progress strip (Invitations, Reminder 1, Reminder 2, Window closes, Final headcount) with times and what was sent; and four sections, each with its own address: **Seating** (seat map, guest lines, not seated), **Guests** (table), **Mail** (host inbox and every guest thread, with a box to reply *as* a guest and Gemini's reading beside each reply) and **Final headcount** (the email as sent, or the provisional lines before the close). That event's open decisions sit beside it with Accept / Hold / Decline.
* **Needs attention**: every event's open decisions, VIPs first, then the VIP watch list and the history. **Open** jumps to that guest on the seat map.
* **Uploads**: every file and what happened to it, with the full list of problems for a rejected one.

**Headcount is a seat map.** Every seat of the venue is drawn and filled in seating priority order: VIP parties first (brass, with a crown badge on the guest's own seat), then everyone else in reply order (basil green; plus-ones in the lighter tile next to their guest). Seat numbers are priority order, not a real table plan. Events of up to 20 seats are drawn as one banquet table with the VIPs at the head; larger events as an open hall filled from the head of the hall, with each party grouped together. A party held for the host's decision waits outside the seats as dashed chairs. Try `sample_large_hall.xlsx` (EV-05: 110 guests, 8 VIPs, 120 seats) from the Upload tab to see the open hall. Click any seat to open that guest's thread and reply box; the exact Final headcount lines and the dietary counts sit beside the map. Icons are [Lucide](https://lucide.dev) (`lucide-react`).

## Stack

Next.js (App Router, TypeScript) on Vercel · Neon Postgres · Google Gemini API · Resend · `exceljs`.

## Setup

```
npm install
copy .env.example .env.local     # then fill in the values
npm run dev                      # http://localhost:3000
npm test                         # 145 unit tests
npm run rubric                   # unit + Playwright suites, scored against the case (out of 100)
```

Tables are created automatically on first request. No migration step.

### Environment variables

| Name | What it is |
|---|---|
| `DATABASE_URL` | Neon Postgres connection string |
| `GEMINI_API_KEY` | reads replies, groups dietary answers, drafts clarification emails |
| `GEMINI_MODEL` | optional, default `gemini-3.8-flash` |
| `RESEND_API_KEY` | Resend API key |
| `RESEND_FROM` | optional, default `Basil & Brass <onboarding@resend.dev>` |
| `MOCK_RECIPIENT` | your own email: **every** email is delivered here, with `Intended recipient:` in the body header and stored in the database |
| `MAIL_DRIVER` | `gmail` or `resend`. Unset: Resend when `RESEND_API_KEY` is set, otherwise mail is stored only |
| `MAIL_LIVE` | `1` sends to the real guest and host addresses. Anything else redirects every email (see `MOCK_RECIPIENT`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | Gmail API credentials, used only when `MAIL_DRIVER=gmail` |
| `GMAIL_POLL_SECONDS` | optional, default `60`: how often a tick checks the inbox for replies |

Without a mail driver the app still works end to end: mail is stored and shown in each event's Mail, just not delivered.

### Sending through Gmail

With `MAIL_DRIVER=gmail` the agent sends as your Google account (no domain needed) and reads guests' replies from its inbox.

1. In Google Cloud: enable the Gmail API; on the consent screen choose External and **Publish app** (in "Testing" the refresh token expires after 7 days); add the scopes `gmail.send` and `gmail.readonly`; create a Web OAuth client with redirect `https://developers.google.com/oauthplayground`.
2. In the OAuth Playground, tick "Use your own OAuth credentials", authorize the two scopes and exchange the code for a refresh token.
3. Set the three Google variables and `MAIL_DRIVER=gmail`. Until you also set `MAIL_LIVE=1`, every email goes to your own inbox with `Intended recipient:` on top, and you can answer it there as the guest.

Replies: each tick (at most once per `GMAIL_POLL_SECONDS`) lists the last three days of the inbox (ids only), opens only messages on threads the agent started, matches them to the guest by `In-Reply-To` (or by the thread, when only one guest is on it), strips the quoted history and runs the usual reply handling. Every inbox message is recorded in `inbound_seen`, so a reply is never counted twice; one that fails on a temporary error (Gmail or database) is retried on the next poll, up to three times. Before sending any reminder or closing a window, a tick reads the inbox once more (at most every 10 seconds), so a reply already in the mailbox stops the reminder. A reply counts by the time it reached the mailbox: one that arrived before the deadline is on time even if it is read after it. Out-of-office replies are ignored, and with `MAIL_LIVE=1` only a reply from the guest's own address counts. Personal Gmail sends about 500 emails a day.

## How timing works (backend scheduler)

All time-based work (reading Gmail replies, reminders, VIP heads-up, window close, sending queued mail) is done by `/api/tick`, and only the backend calls it. The dashboard just reads `/api/state`; reminders and closes happen whether or not anyone has it open.

* **Production: pg_cron + pg_net in Supabase.** A pg_cron job (`basil-brass-tick`) POSTs to `/api/tick` every 30 seconds through pg_net. The tick URL and the bearer secret live in Supabase Vault, not in the job text. Set it up (idempotent) with:
  ```
  DATABASE_URL=... TICK_URL=https://<app>/api/tick CRON_SECRET=<same as on Vercel> npx tsx scripts/pg-cron.ts install
  DATABASE_URL=... npx tsx scripts/pg-cron.ts status     # job, last runs, app heartbeat
  DATABASE_URL=... npx tsx scripts/pg-cron.ts remove
  ```
* **`/api/tick` needs `Authorization: Bearer $CRON_SECRET`.** On Vercel it refuses to run (503) if `CRON_SECRET` is not set, so it is never open to the public. Locally, without a secret, it is open.
* **Development: a local timer.** `next dev` / `next start` (not on Vercel) run the same tick every `TICK_INTERVAL_SECONDS` (default 30) from `instrumentation.ts`; `TICK_INTERVAL_SECONDS=0` turns it off (the Playwright run does, and moves time itself).
* **Safe to call often or concurrently.** Every step claims its work atomically, so overlapping calls never double-send. Before a reminder or a close, the tick reads the inbox once more.
* **Heartbeat.** Each tick records when it ran and who called it (`scheduler_runs`); the dashboard header shows "Scheduler ran 12s ago · pg_cron" and turns red if no tick ran for two minutes.
* Preview deployments are behind Vercel login, so pg_cron only drives production.

## Rules as built

* Window closes `rsvp_window_minutes` after the first email (upload time); the window may be at most 120 minutes, since the owner expects the final headcount within two hours. Reminder 1 = one gap after the invitation, reminder 2 = one gap after reminder 1; a reminder that would land on or after close is not sent.
* Clarification: one per guest, separate from reminders. Still unclear => counts as `NO_REPLY` (not attending). VIP still unclear => `[EV-01] ESCALATION [G004]` to the host.
* Seating is decided in one pass at close: VIPs first (by reply time among themselves), then everyone by the time of the reply that made their answer clear. Exact tie: single before party, then alphabetical. A party that does not fit is waitlisted whole; later parties that do fit are still seated.
* Plus-ones: stated numbers up to 4 are taken as is. Vague: family = 1+3, friends = 1+2, spouse = 1+1. More than 4 is **not** auto-seated; the host gets an alert (Accept / Decline / Hold). Unaccepted at close, such a party shows as `WAITLISTED`.
* If Gemini is unavailable, a keyword reader (`lib/core/fallbackReader.ts`) reads yes / no / maybe / stop, the party size ("bringing 2 friends", "me + hubby", "6 of us", "+3") and common dietary words, and marks the reading for a double-check. Mixed signals become unclear (one clarification); a yes with no readable party size ("the whole family") goes to the host instead of a guessed count.
* VIPs: same two-reminder cap with warmer wording; host heads-up if a VIP has not replied one gap after reminder 1; host alerted at once if VIP yeses pass capacity (or at close).
* Declined / "leave me alone" guests are recorded `DECLINED` and never emailed again (not even acknowledgements).
* Every other reply gets an immediate "we've got your response" email. Seat confirmations and waitlist notices go out only after close.
* A reply after close becomes a "Host decision needed" item. Accept seats the guest if there is free space (otherwise waitlists them) and tells the guest. **No second Final headcount email is sent.**
* An unclear reply never overrides an existing clear answer; the latest clear reply wins. Re-confirming "yes" keeps the guest's place in the seating order.
* Dietary: Gemini groups related answers into categories ("veg" + "vegetarian"). Plus-ones share the guest's needs unless the guest says a need is theirs only. Counts cover seated people only.
* Re-uploading an existing `event_id` is an error. Use **Delete event** on the event's page to re-run a file.

### Final headcount email

Subject `[EV-01] Final headcount`, body:

```
G001 | ATTENDING | 2
G002 | DECLINED | 0
G003 | WAITLISTED | 0
G004 | NO_REPLY | 0

Total headcount (including plus-ones): 2

Dietary requirements:
vegetarian: 2
```

## Validation

All problems are collected and shown together on the New event page and on Uploads. If a valid host email exists, the host also gets `[EV-xx] File rejected`. Nothing is ever sent to guests for a rejected file.

Format: `Invalid field found: venue_capacity (Event, row 2): got "asbd", expected a whole number of 1 or more`

Warnings that still run: extra columns, window not longer than the gap (no reminders), fewer than two gaps fit, VIPs alone exceed capacity.

## Rubric and tests

`npm run rubric` scores the build against the case (MESA T2 mid-term, Basil & Brass). It runs the Vitest suite and the Playwright suite offline, then prints one row per criterion, a total out of 100, and the failing tests behind every lost criterion. `npm run rubric -- --min 90` exits non-zero below 90.

One-time setup: `npm install` and `npx playwright install chromium`. No database, Gemini key or Resend key is needed.

* `tests/agent/*` drive `lib/agent.ts` end to end: upload, replies, reminders, close and host decisions run against an in-process Postgres (PGlite), a fake clock and a scripted Gemini (`tests/support/geminiScript.ts`). The outbox table is the evidence for what was emailed.
* `e2e/*.spec.ts` run the real dashboard in Chromium against `next dev` on PGlite, a fake Gemini server (`e2e/fake-gemini.ts`, which can also simulate an outage) and a test-only route that moves an event's clock forward. `e2e/rubric-criteria.spec.ts` proves every criterion clause on screen.
* `e2e/gmail/*.spec.ts` (Playwright project `gmail`) run a second app server with `MAIL_DRIVER=gmail` against a fake Gmail (`e2e/fake-gmail.ts`): invitations sent and redirected, replies matched although Gmail rewrites the Message-ID, a reply in the inbox stopping a due reminder, retry after a temporary Gmail error, out-of-office ignored, and a reply received before the deadline counting after it. The config overrides every Google variable, so the real account in `.env.local` is never used.
* A test counts as evidence for a criterion when its title carries the tag, e.g. `[R04]`. A criterion earns its points only if every suite it lists (all twelve list both unit and e2e) has at least one test tagged with it, and every tagged test passes. The catalogue, with the case sentence behind each criterion, is in `rubric/criteria.json`.

| ID | Criterion | Points |
|---|---|---|
| R01 | Rejected file tells the host clearly and sends nothing to guests | 10 |
| R02 | One invitation per guest asking attendance, plus-ones and dietary needs | 6 |
| R03 | Reminders after the gap, at most two, none at or after close; window within two hours | 10 |
| R04 | Declined or stop-contact guests are never emailed again | 10 |
| R05 | Maybe/unclear gets exactly one clarification; still unclear counts as not attending | 8 |
| R06 | Plus-ones take seats; seated people never exceed capacity | 10 |
| R07 | Over capacity: VIPs first, then reply order; waitlisted guests are told | 10 |
| R08 | Silent VIP at close: not counted, separate `ESCALATION [Gxxx]` email to the host | 8 |
| R09 | Exactly one Final headcount email: exact guest lines, total, dietary counts | 12 |
| R10 | Every outbound subject starts with the event ID `[EV-xx]` | 5 |
| R11 | Email goes only to guests and the host, never the caterer | 5 |
| R12 | (design choice) guest text is data; Gemini outage falls back; repeated close/tick never double-sends | 6 |

**Score: 100 / 100.** The first run scored 85: a window over two hours was accepted (R03), and the VIP escalation subject lacked the `[EV-xx]` prefix (R10). Both are fixed: windows over 120 minutes are rejected, and the escalation subject is `[EV-01] ESCALATION [G004]`.

### Test-only switches (never set these in production)

| Variable | Effect |
|---|---|
| `DB_DRIVER=pglite` | in-process Postgres instead of Neon (`DATABASE_URL` is then not used) |
| `GEMINI_BASE_URL` | send Gemini calls to this base URL (the fake server in tests) |
| `ENABLE_TEST_ROUTES=1` | enables `POST /api/test/advance` (`{ eventId, minutes }`); otherwise it answers 404 |

Ports used by Playwright: 3310 (app) and 3319 (fake Gemini).

## Code layout

* `lib/core/*` pure, tested logic (validation, workbook reading, seating, plus-one/reply normalisation, dietary, scheduling, headcount format). No database or UI.
* `lib/agent.ts` the state machine (upload, replies, tick, close, host decisions).
* `lib/ai.ts`, `lib/email.ts`, `lib/db.ts`, `lib/templates.ts` integrations and wording.
* `app/` dashboard and API routes. `scripts/make-samples.ts` regenerates `public/samples/*.xlsx`.
* `tests/` unit tests (validation rules, VIP ordering, tie-break, whole-party waitlisting, over-capacity VIPs, over-4 plus-ones, scheduling, exact output format, shipped samples) and `tests/agent/` end-to-end agent tests; `e2e/` Playwright; `rubric/` and `scripts/rubric*.ts` the case rubric.

## Deploy

Push to GitHub, import the repo in Vercel, add the environment variables above, deploy. Then set `CRON_SECRET` on Vercel and install the pg_cron job (see "How timing works").
