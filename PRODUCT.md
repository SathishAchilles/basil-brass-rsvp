# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- **Agency executive at Basil & Brass** (Pune events agency, ~15 client dinners and offsites a month, 40 to 120 guests each). Today they email guest lists, chase non-repliers and keep a spreadsheet tally. In this tool they upload an event file, watch replies come in, act on host alerts, and read the final headcount.
- **Event host** (the client): uploads one guest list and wants a reliable headcount and dietary summary back without anyone chasing guests. Receives the Final headcount and VIP escalation emails.
- **Demo / grading audience**: the product is first shown in a ~6 minute demo for the MESA Term 2 mid-term build (see `DEMO_SCRIPT.md`). It must read as a real agency tool, and make the agent's behaviour easy to follow live.

## Product Purpose
An RSVP agent that turns one Excel guest list into a correct final headcount. It emails every guest, chases silent ones (at most two reminders), reads free-text replies with Gemini, sends one clarification for unclear replies, enforces venue capacity (plus-ones take seats, VIPs first, then reply order, waitlist told clearly), escalates silent VIPs to the host, and sends the host one `[EV-xx] Final headcount` email. Success: the headcount is right every time, so the caterer is never over-ordered (a wrong count costs the agency ₹40,000 to ₹60,000).

## Positioning
Replaces a person chasing guests and a hand-kept spreadsheet with an agent whose every decision is visible: each email, each reply, Gemini's reading of it, and why each guest is seated, waitlisted or escalated.

## Operating Context
- Input: an `.xlsx` with a Guests sheet (guest_id, name, email, vip) and an Event sheet (event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes, at most 120). Samples in `public/samples/`.
- Emails are mocked: all mail is redirected to one inbox and shown in Mail threads. The system talks to guests and the host only and never contacts the caterer; the planner forwards the final list by hand.
- The dashboard polls the agent while open; windows are short in demos (2 minute gap, 10 minute window).

## Capabilities and Constraints
- Sections (keep all seven): Upload, Events, Guests, Mail threads, Host alerts, Headcount, Errors.
- Mail threads must keep the box to reply *as* a guest and show Gemini's reading beside each reply.
- Host alerts: VIP escalations, late replies, parties over 4 plus-ones and unusual replies, with Accept / Decline / Hold.
- Final headcount format is fixed: `G001 | ATTENDING | 2` lines, then total including plus-ones, then dietary counts.
- Rejected files: every error listed together, nothing sent to guests, host emailed when a valid host email exists.
- Stack: Next.js App Router, React 19, plain CSS in `app/globals.css`; Playwright tests select by visible text and role (`nav.tabs button`, `.msg`, `.reading`, `pre.mono`, `.errbox`).

## Brand Commitments
- Name: **Basil & Brass** (events agency). Keep it as the page's brand.
- No logo or brand palette has been provided.

## Evidence on Hand
- The case brief (MESA T2 mid-term, Basil & Brass Events) and `DEMO_SCRIPT.md`.
- Sample event files in `public/samples/`.
- No customer testimonials, metrics or logos exist; do not invent any.

## Product Principles
1. The headcount is the product: the final number and its reasons are always one glance away.
2. Show the agent's work: every email, reading and seating decision is inspectable.
3. The host decides the hard cases: VIP and odd replies surface first and clearly.
4. Nothing reaches a guest by surprise: rejected files and declined guests are visibly safe.

## Accessibility & Inclusion
Desktop-first (laptop demos and desk work). WCAG 2.2 AA contrast and full keyboard use.
