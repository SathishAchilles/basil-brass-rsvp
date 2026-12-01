# Demo script (about 6 minutes)

Use `sample_valid_dinner.xlsx` (EV-01, 12 guests, G003 and G004 are VIPs, capacity 14, gap 2 min, window 10 min). Have your mock inbox open in another tab. The dashboard is event-first: a sidebar on the left, and each event has its own page.

**0:00 Intro (20s).** "Basil & Brass agent: upload a guest list, it emails guests, chases replies, reads answers with Gemini, seats people, and sends the host one final headcount. Reminders and the close run on the backend on their own; the page only shows what happened. Emails are redirected to my inbox."

**0:20 Valid upload (30s).** Sidebar → **New event** → drop `sample_valid_dinner.xlsx`. The event's page opens with "Started EV-01. Invitations are going out to 12 guests." Point at the header (close time, host, settings) and the progress strip: Invitations done, Reminder 1 next at its time. Show the invitations in your inbox with the `Intended recipient` header.

**1:00 Replies, in their own words (90s).** On the event page, **Mail**:
* G001: "Yes! Coming with my wife, she's veg." → Gemini: yes, 1 plus-one (assumed or stated), dietary veg both. Show the "Reply received" email.
* G002: "Can't make it, sorry." → DECLINED, no further email.
* G005: "stop emailing me please" → recorded DECLINED, no email.
* G006: "Bringing the whole family" → assumed 1+3, shown as *assumed*.

Switch to **Seating**: the seated guests appear on the table, VIPs at the head.

**2:30 Maybe, then clarify (45s).** G007: "Maybe, depends on work." → clarification email appears. Reply as G007: "Yes, just me, vegetarian." → counted; their place in the order is the clarifying reply.

**3:15 VIP and escalation (60s).** G003 (VIP): reply "Yes, with 2 friends." G004 (VIP): say nothing. Watch the progress strip tick Reminder 1 ("Sent to N silent guests"). After one gap, the VIP heads-up appears in the host inbox and beside the seat map. At close, `[EV-01] ESCALATION [G004]` arrives and waits in **Needs attention** (the sidebar shows the count) with Accept / Hold / Decline.

**4:15 Waitlist (45s).** **New event** → `sample_waitlist_demo.xlsx` (capacity 6): reply yes with plus-ones for several guests so a party does not fit. At close, show that party WAITLISTED whole and the waitlist email. Optionally run `sample_party_over_4.xlsx` and reply "yes, 6 of us plus 5 cousins" to show the over-4 decision.

**5:00 Final headcount (45s).** When the window closes the progress strip is all done. **Final headcount** shows `[EV-01] Final headcount` exactly as emailed: the `G001 | ATTENDING | 2` lines, total, dietary counts. Type a late reply as a guest: it appears as a decision beside the seat map; click Accept.

**5:45 Bad file (30s).** **New event** → `bad_capacity.xlsx`: exact error `Invalid field found: venue_capacity (Event, row 2): got "asbd", expected a whole number of 1 or more`, and nothing is sent to guests. Then `bad_many_errors.xlsx` to show all errors at once. **Uploads** lists both with their problems.

**Tips.** Short windows make a good demo: you can edit a sample's Event sheet (gap 1, window 6). Use **Delete event** on the event's page to re-run a file. Resend free tier is 100 emails/day, so do not run too many large events back to back.
