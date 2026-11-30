# Demo script (about 6 minutes)

Use `sample_valid_dinner.xlsx` (EV-01, 12 guests, G003 and G004 are VIPs, capacity 14, gap 2 min, window 10 min). Have your mock inbox open in another tab. Keep the Mail threads tab visible.

**0:00 Intro (20s).** "Basil & Brass agent: upload a guest list, it emails guests, chases replies, reads answers with Gemini, seats people, and sends the host one final headcount. Emails are redirected to my inbox; this Mail threads tab shows who got what."

**0:20 Valid upload (30s).** Upload tab → drop `sample_valid_dinner.xlsx`. Show "Started EV-01". Events tab: time left, 0 of 14 seats. Show invitations in your inbox with the `Intended recipient` header.

**1:00 Replies, in their own words (90s).** Mail threads tab, EV-01:
* G001: "Yes! Coming with my wife, she's veg." → Gemini: yes, 1 plus-one (assumed or stated), dietary veg both. Show the "Reply received" email.
* G002: "Can't make it, sorry." → DECLINED, no further email.
* G005: "stop emailing me please" → recorded DECLINED, no email.
* G006: "Bringing the whole family" → assumed 1+3, shown as *assumed*.

**2:30 Maybe, then clarify (45s).** G007: "Maybe, depends on work." → clarification email appears. Reply as G007: "Yes, just me, vegetarian." → counted; their place in the order is the clarifying reply.

**3:15 VIP and escalation (60s).** G003 (VIP): reply "Yes, with 2 friends." G004 (VIP): say nothing. After one gap, Host alerts/Host inbox shows the VIP heads-up. At close, `[EV-01] ESCALATION [G004]` arrives; Host alerts tab shows it with Accept / Decline / Hold.

**4:15 Waitlist (45s).** Upload `sample_waitlist_demo.xlsx` (capacity 6): reply yes with plus-ones for several guests so a party does not fit. At close, show that party WAITLISTED whole and the waitlist email. Optionally upload `sample_party_over_4.xlsx` and reply "yes, 6 of us plus 5 cousins" to show the over-4 host alert.

**5:00 Final headcount (45s).** When the window closes: host inbox shows `[EV-01] Final headcount` with the exact `G001 | ATTENDING | 2` lines, total, dietary counts. Headcount tab shows "Ready to send to the caterer". Type a late reply as a guest: it appears as Host decision needed; click Accept.

**5:45 Bad file (30s).** Upload `bad_capacity.xlsx`: exact error `Invalid field found: venue_capacity (Event, row 2): got "asbd", expected a whole number of 1 or more`. Then `bad_many_errors.xlsx` to show all errors at once and that the app keeps running. Errors tab lists both.

**Tips.** Short windows make a good demo: you can edit a sample's Event sheet (gap 1, window 6). Use Delete on the Events tab to re-run a file. Resend free tier is 100 emails/day, so do not run too many large events back to back.
