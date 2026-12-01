"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Armchair, Bell, CalendarDays, ChevronRight, Crown, FileSpreadsheet, Mail, Plus, ScrollText, Trash2, Upload as UploadIcon, Users, X,
  type LucideIcon,
} from "lucide-react";
import type { buildState } from "@/lib/state";
import { buildSeats, hallLayout, layoutFor, tableLayout, type Seat, type SeatKind } from "@/lib/core/seatmap";

type State = Awaited<ReturnType<typeof buildState>>;
type EventView = State["events"][number];
type GuestView = EventView["guests"][number];
type Msg = State["messages"][number];
type Alert = State["alerts"][number];

// ---------------------------------------------------------------- routes (hash, so back/forward and links work)
type Section = "seating" | "guests" | "mail" | "final";
type View =
  | { k: "events" }
  | { k: "new" }
  | { k: "attention" }
  | { k: "uploads" }
  | { k: "event"; id: string; s: Section };

const SECTIONS: { s: Section; label: string; icon: LucideIcon }[] = [
  { s: "seating", label: "Seating", icon: Armchair },
  { s: "guests", label: "Guests", icon: Users },
  { s: "mail", label: "Mail", icon: Mail },
  { s: "final", label: "Final headcount", icon: ScrollText },
];

function parseHash(h: string): View {
  const p = h.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (p[0] === "new") return { k: "new" };
  if (p[0] === "attention") return { k: "attention" };
  if (p[0] === "uploads") return { k: "uploads" };
  if (p[0] === "event" && p[1]) {
    const s = (SECTIONS.find((x) => x.s === p[2])?.s ?? "seating") as Section;
    return { k: "event", id: p[1], s };
  }
  return { k: "events" };
}
function hrefOf(v: View): string {
  if (v.k === "event") return `#/event/${encodeURIComponent(v.id)}/${v.s}`;
  return v.k === "events" ? "#/" : `#/${v.k}`;
}

const SAMPLES = [
  ["sample_valid_dinner.xlsx", "Valid: 12 guests, 2 VIPs, capacity 14"],
  ["sample_waitlist_demo.xlsx", "Small venue (capacity 6): shows waitlisting"],
  ["sample_vips_over_capacity.xlsx", "VIPs alone exceed capacity"],
  ["sample_party_over_4.xlsx", "Includes guests likely to bring over 4 plus-ones"],
  ["sample_large_hall.xlsx", "Large event: 110 guests, 8 VIPs, capacity 120 (open hall)"],
  ["bad_capacity.xlsx", "Invalid: venue_capacity is text"],
  ["bad_missing_sheet.xlsx", "Invalid: Event sheet missing"],
  ["bad_empty_guests.xlsx", "Invalid: Guests sheet has no rows"],
  ["bad_duplicate_emails.xlsx", "Invalid: duplicate emails and ids"],
  ["bad_many_errors.xlsx", "Invalid: many problems at once"],
] as const;

const fmt = (ms: number | null | undefined) =>
  ms ? new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: true }) : "—";
const clock = (ms: number | null | undefined) =>
  ms ? new Date(ms).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }) : "—";

function leftText(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Short status tone for a guest, used for colour only. */
function tone(status: string): "ok" | "act" | "wait" | "muted" {
  if (status.startsWith("ATTENDING") || status.startsWith("YES")) return "ok";
  if (status.startsWith("HOLD") || status.startsWith("WAITLISTED")) return "act";
  if (status.startsWith("DECLINED")) return "muted";
  if (status.startsWith("UNCLEAR") || status.startsWith("REPLIED")) return "wait";
  return "muted";
}

async function decideAlert(id: number, decision: string): Promise<string> {
  const r = await fetch(`/api/alerts/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }) });
  const j = await r.json();
  return j.message ?? "";
}

const isOpenAlert = (a: Alert) => a.needs_decision && (a.status === "pending" || a.status === "held");
function vipTest(events: EventView[]) {
  const keys = new Set(events.flatMap((e) => e.guests.filter((g) => g.vip).map((g) => `${e.event.event_id}|${g.guest_id}`)));
  return (a: Alert) => a.type === "escalation" || a.type === "vip_over_capacity" || a.type === "vip_silence" || (!!a.guest_id && keys.has(`${a.event_id}|${a.guest_id}`));
}

/** What a just-uploaded event shows on arrival. */
type Flash = { eventId: string; guestCount?: number; warnings: string[] };

// ---------------------------------------------------------------- app shell
export default function Page() {
  const [view, setView] = useState<View>({ k: "events" });
  const [state, setState] = useState<State | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [skew, setSkew] = useState(0);
  const [, setTickN] = useState(0);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [focus, setFocus] = useState<{ guestId: string; n: number } | null>(null);

  useEffect(() => {
    const read = () => setView(parseHash(window.location.hash));
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const go = useCallback((v: View) => {
    const h = hrefOf(v);
    if (window.location.hash !== h) window.location.hash = h;
    else setView(v);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/state", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "failed to load");
      setState(j);
      setSkew(j.now - Date.now());
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : "failed to load");
    }
  }, []);

  useEffect(() => {
    refresh();
    const a = setInterval(refresh, 3000);
    const b = setInterval(() => setTickN((n) => n + 1), 1000);
    // The page only reads state. Reminders and closes run on the backend scheduler (pg_cron in
    // production, a local timer in development), whether or not this page is open.
    return () => { clearInterval(a); clearInterval(b); };
  }, [refresh]);

  const events = state?.events ?? [];
  const alerts = state?.alerts ?? [];
  const messages = state?.messages ?? [];
  const now = Date.now() + skew;
  const openCount = alerts.filter((a) => isOpenAlert(a) && events.some((e) => e.event.event_id === a.event_id)).length;
  const cur = view.k === "event" ? events.find((e) => e.event.event_id === view.id) ?? null : null;

  const openGuest = (evId: string, guestId: string | null) => {
    go({ k: "event", id: evId, s: "seating" });
    if (guestId) setFocus((f) => ({ guestId, n: (f?.n ?? 0) + 1 }));
  };

  return (
    <div className="shell">
      <Sidebar view={view} events={events} alerts={alerts} openCount={openCount} now={now} scheduler={state?.scheduler ?? null} go={go} />
      <main className="content">
        {loadErr && <div className="errbox" role="alert">Could not load data: {loadErr}</div>}
        {view.k === "events" && <EventsHome events={events} messages={messages} now={now} go={go} loaded={!!state} />}
        {view.k === "new" && (
          <NewEvent
            onDone={refresh}
            onStarted={(f) => { setFlash(f); go({ k: "event", id: f.eventId, s: "seating" }); }}
          />
        )}
        {view.k === "attention" && <AttentionPage alerts={alerts} events={events} onChange={refresh} onOpen={openGuest} />}
        {view.k === "uploads" && <UploadsPage uploads={state?.uploads ?? []} messages={messages} go={go} />}
        {view.k === "event" && (
          cur ? (
            <EventPage
              key={cur.event.event_id}
              ev={cur}
              section={view.s}
              now={now}
              messages={messages}
              alerts={alerts}
              events={events}
              flash={flash?.eventId === cur.event.event_id ? flash : null}
              onDismissFlash={() => setFlash(null)}
              onChange={refresh}
              onOpen={openGuest}
              focus={focus}
              go={go}
            />
          ) : state ? (
            <section className="glass panel empty">
              <h1 className="pagetitle">{view.id} was not found</h1>
              <p>It may have been deleted. <a href={hrefOf({ k: "events" })}>Back to all events</a></p>
            </section>
          ) : null
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------- sidebar
function Sidebar({ view, events, alerts, openCount, now, scheduler, go }: {
  view: View; events: EventView[]; alerts: Alert[]; openCount: number; now: number; scheduler: State["scheduler"]; go: (v: View) => void;
}) {
  const item = (v: View, label: string, Icon: LucideIcon, extra?: React.ReactNode) => {
    const on = view.k === v.k;
    return (
      <a href={hrefOf(v)} className={"navitem" + (on ? " on" : "")} aria-current={on ? "page" : undefined}>
        <Icon size={17} strokeWidth={1.75} aria-hidden />
        <span>{label}</span>
        {extra}
      </a>
    );
  };
  return (
    <aside className="sidebar glass" aria-label="Basil & Brass">
      <a href={hrefOf({ k: "events" })} className="brand">Basil <span>&amp;</span> Brass<small>RSVP agent</small></a>
      <button className="btn newbtn" onClick={() => go({ k: "new" })}><Plus size={16} strokeWidth={2} aria-hidden />New event</button>
      <nav className="mainnav" aria-label="Main">
        {item({ k: "events" }, "Events", CalendarDays)}
        {item({ k: "attention" }, "Needs attention", Bell, openCount > 0 ? <span className="badge" aria-label={`${openCount} open`}>{openCount}</span> : null)}
        {item({ k: "uploads" }, "Uploads", FileSpreadsheet)}
      </nav>
      {events.length > 0 && (
        <nav className="evnav" aria-label="Your events">
          <h2>Your events</h2>
          {events.map((e) => {
            const on = view.k === "event" && view.id === e.event.event_id;
            const open = alerts.filter((a) => a.event_id === e.event.event_id && isOpenAlert(a)).length;
            const live = e.event.status === "running";
            return (
              <a key={e.event.event_id} href={hrefOf({ k: "event", id: e.event.event_id, s: view.k === "event" && on ? view.s : "seating" })}
                className={"evlink" + (on ? " on" : "")} aria-current={on ? "page" : undefined}>
                <span className="evname">{e.event.event_name}</span>
                <span className="evsub">
                  <i className={"evdot" + (live ? "" : " done")} aria-hidden />
                  {e.event.event_id} · {live ? `${leftText(e.event.close_at - now)} left` : "Closed"}
                  {open > 0 && <span className="badge sm" aria-label={`${open} need a decision`}>{open}</span>}
                </span>
              </a>
            );
          })}
        </nav>
      )}
      <div className="sidefoot">
        <SchedulerStatus s={scheduler} />
        <p className="note">Test mail: every email goes to one inbox. The caterer is never emailed.</p>
      </div>
    </aside>
  );
}

/** A page's own header: title, one line of context, and its actions. */
function PageHead({ title, sub, children, id }: { title: React.ReactNode; sub?: React.ReactNode; children?: React.ReactNode; id?: string }) {
  return (
    <header className="pagehead">
      <div className="ph-main">
        <div className="ph-title"><h1 className="pagetitle">{title}</h1>{id && <span className="idchip">{id}</span>}</div>
        {sub && <p className="ph-sub">{sub}</p>}
      </div>
      {children && <div className="ph-actions">{children}</div>}
    </header>
  );
}

// ---------------------------------------------------------------- progress (invites -> reminders -> close -> final)
type Step = { label: string; at: number | null; detail: string; state: "done" | "now" | "next" | "skip" };

function progressOf(ev: EventView, messages: Msg[], now: number): Step[] {
  const e = ev.event;
  const sent = (k: string) => messages.filter((m) => m.event_id === e.event_id && m.kind === k).length;
  const closed = e.status === "closed";
  const r1 = e.started_at + e.gap_min * 60_000;
  const r2 = r1 + e.gap_min * 60_000;
  const reminder = (n: 1 | 2, at: number): Step => {
    const c = sent(`reminder_${n}`);
    if (at >= e.close_at) return { label: `Reminder ${n}`, at: null, detail: "Would land after the close: not sent", state: "skip" };
    if (c > 0) return { label: `Reminder ${n}`, at, detail: `Sent to ${c} silent guest${c === 1 ? "" : "s"}`, state: "done" };
    if (now >= at || closed) return { label: `Reminder ${n}`, at, detail: "None sent", state: "done" };
    return { label: `Reminder ${n}`, at, detail: "Goes to guests who have not replied", state: "next" };
  };
  const steps: Step[] = [
    { label: "Invitations", at: e.started_at, detail: `Sent to ${ev.counts.invited} guests`, state: "done" },
    reminder(1, r1),
    reminder(2, r2),
    { label: "Window closes", at: e.close_at, detail: closed ? "Seats decided in one pass" : `${leftText(e.close_at - now)} left`, state: closed ? "done" : "next" },
    { label: "Final headcount", at: closed ? e.closed_at : null, detail: closed ? `Emailed to ${e.host_email}` : "Sent to the host at the close", state: closed ? "done" : "next" },
  ];
  const first = steps.findIndex((s) => s.state === "next");
  if (first >= 0) steps[first] = { ...steps[first], state: "now" };
  return steps;
}

function Progress({ steps }: { steps: Step[] }) {
  return (
    <ol className="progress" aria-label="Progress">
      {steps.map((s) => (
        <li key={s.label} className={"step " + s.state} aria-current={s.state === "now" ? "step" : undefined}>
          <span className="pt" aria-hidden />
          <span className="pl">{s.label}{s.at ? <time> {clock(s.at)}</time> : null}</span>
          <span className="pd">{s.state === "now" ? <b>Next · </b> : null}{s.detail}</span>
        </li>
      ))}
    </ol>
  );
}

/** One line for an event list: where it is in its run. */
function stageLine(ev: EventView, messages: Msg[], now: number) {
  const steps = progressOf(ev, messages, now);
  const cur = steps.find((s) => s.state === "now");
  if (!cur) return "Final headcount sent";
  return cur.at ? `Next: ${cur.label.toLowerCase()} at ${clock(cur.at)}` : `Next: ${cur.label.toLowerCase()}`;
}

// ---------------------------------------------------------------- events home
function EventsHome({ events, messages, now, go, loaded }: { events: EventView[]; messages: Msg[]; now: number; go: (v: View) => void; loaded: boolean }) {
  const live = events.filter((e) => e.event.status === "running");
  return (
    <>
      <PageHead
        title="Events"
        sub={events.length ? `${live.length} collecting replies · ${events.length - live.length} closed` : "Upload a guest list to start an event."}
      >
        <button className="btn" onClick={() => go({ k: "new" })}><Plus size={15} strokeWidth={2} aria-hidden />New event</button>
      </PageHead>
      {loaded && events.length === 0 && (
        <section className="glass panel firstrun">
          <h2>Start with one guest list</h2>
          <p>Upload an Excel file with a <b>Guests</b> sheet and an <b>Event</b> sheet. The agent emails every guest, chases the silent ones twice, reads their replies, and sends the host one Final headcount when the window closes.</p>
          <div className="row">
            <button className="btn" onClick={() => go({ k: "new" })}><UploadIcon size={15} strokeWidth={2} aria-hidden />Upload a guest list</button>
            <span className="muted">or run one of the sample files there.</span>
          </div>
        </section>
      )}
      {events.length > 0 && (
        <ul className="evlist" aria-label="All events">
          {events.map((e) => {
            const pct = Math.min(100, Math.round((e.seatsUsed / e.event.capacity) * 100));
            const live = e.event.status === "running";
            return (
              <li key={e.event.event_id} className="glass evrow">
                <a href={hrefOf({ k: "event", id: e.event.event_id, s: "seating" })} className="evrow-link">
                  <span className="er-name">
                    <span className="er-title"><b>{e.event.event_name}</b><span className="idchip">{e.event.event_id}</span></span>
                    <span className="muted">{stageLine(e, messages, now)}</span>
                  </span>
                  <span className="er-status">
                    <span className={"pill " + (live ? "warn" : "ok")}>{live ? "Collecting replies" : "Closed"}</span>
                    <span className="muted">{live ? `Closes ${clock(e.event.close_at)} · ${leftText(e.event.close_at - now)} left` : `Closed ${fmt(e.event.closed_at)}`}</span>
                  </span>
                  <span className="er-seats">
                    <span><b>{e.seatsUsed}</b> of {e.event.capacity} seats{e.isFinal ? "" : " so far"}</span>
                    <span className="meter" aria-hidden><span style={{ width: pct + "%" }} /></span>
                  </span>
                  <span className="er-replies">
                    <span><b>{e.counts.replied}</b> of {e.counts.invited} replied</span>
                    {e.pendingDecisions > 0 && <span className="pill bad">{e.pendingDecisions} to decide</span>}
                  </span>
                  <ChevronRight size={18} strokeWidth={1.75} className="er-go" aria-hidden />
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

// ---------------------------------------------------------------- new event (upload)
type UploadRes = { ok: boolean; event_id?: string; errors: string[]; warnings: string[]; hostNotified?: boolean; guestCount?: number };

function NewEvent({ onDone, onStarted }: { onDone: () => Promise<void>; onStarted: (f: Flash) => void }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<UploadRes | null>(null);
  const [over, setOver] = useState(false);
  const [pick, setPick] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function send(file: File) {
    setBusy(true);
    setRes(null);
    let started: Flash | null = null;
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const j = (await r.json()) as UploadRes;
      if (j.ok && j.event_id) started = { eventId: j.event_id, guestCount: j.guestCount, warnings: j.warnings };
      else setRes(j);
    } catch (e) {
      setRes({ ok: false, errors: ["Could not reach the server: " + (e instanceof Error ? e.message : "unknown")], warnings: [] });
    } finally {
      // Load the new event first, then open it, so its page never shows "not found".
      await onDone();
      if (started) onStarted(started);
      setBusy(false);
    }
  }

  async function runSample(name: string) {
    try {
      const r = await fetch(`/samples/${name}`);
      if (!r.ok) throw new Error("sample not found");
      const blob = await r.blob();
      await send(new File([blob], name, { type: blob.type }));
    } catch (e) {
      setRes({ ok: false, errors: ["Could not load the sample: " + (e instanceof Error ? e.message : "unknown")], warnings: [] });
    }
  }

  return (
    <>
      <PageHead title="New event" sub="Upload the guest list. If anything in it is wrong, nothing is sent to guests and you see exactly what to fix." />
      <section className="glass panel upload">
        <div
          className={"drop" + (over ? " over" : "")}
          role="button"
          tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.current?.click(); } }}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) send(f); }}
        >
          <UploadIcon size={24} strokeWidth={1.75} aria-hidden />
          <b>{busy ? "Checking the file and starting the event…" : "Drop the .xlsx here, or click to choose it"}</b>
          <span className="muted">Invitations go out as soon as the file passes the checks.</span>
          <input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) send(f); e.target.value = ""; }} />
        </div>
        {res && !res.ok && (
          <div className="errbox" role="alert">
            <b>This file was rejected. Nothing was sent to guests.</b>
            {res.hostNotified ? " The host has been emailed." : " No valid host email was found, so only this dashboard shows the problem."}
            <ul>{res.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
            {res.warnings.length > 0 && <div className="warnbox"><ul>{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
          </div>
        )}
        <div className="format">
          <h2>What the file needs</h2>
          <dl>
            <dt>Guests sheet</dt><dd>guest_id, name, email, vip (Yes or No)</dd>
            <dt>Event sheet</dt><dd>event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes (at most 120)</dd>
          </dl>
        </div>
        <div className="samples">
          <h2>No file handy?</h2>
          <div className="row">
            <select aria-label="Sample file" value={pick} disabled={busy} onChange={(e) => setPick(e.target.value)}>
              <option value="">Choose a sample file…</option>
              {SAMPLES.map(([f, d]) => <option key={f} value={f}>{f.replace(".xlsx", "")} — {d}</option>)}
            </select>
            <button className="btn" disabled={busy || !pick} onClick={() => runSample(pick)}>Run sample</button>
            {pick ? <a className="btn ghost" href={`/samples/${pick}`} download>Download</a> : <span className="btn ghost" aria-disabled="true">Download</span>}
          </div>
        </div>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- one event
function EventPage({ ev, section, now, messages, alerts, events, flash, onDismissFlash, onChange, onOpen, focus, go }: {
  ev: EventView; section: Section; now: number; messages: Msg[]; alerts: Alert[]; events: EventView[]; flash: Flash | null;
  onDismissFlash: () => void; onChange: () => void; onOpen: (evId: string, guestId: string | null) => void;
  focus: { guestId: string; n: number } | null; go: (v: View) => void;
}) {
  const e = ev.event;
  const live = e.status === "running";
  const finalMail = messages.find((m) => m.event_id === e.event_id && m.kind === "final_headcount");
  const [confirmDel, setConfirmDel] = useState(false);
  async function del() {
    await fetch(`/api/events/${encodeURIComponent(e.event_id)}`, { method: "DELETE" });
    await onChange();
    go({ k: "events" });
  }
  const id = e.event_id;
  const mine = alerts.filter((a) => a.event_id === id);

  return (
    <div className="evpage">
      <header className="pagehead evheader">
        <div className="ph-main">
          <div className="ph-title"><h1 className="pagetitle">{e.event_name}</h1><span className="idchip">{id}</span></div>
          <p className="ph-sub when">
            {ev.isFinal
              ? <>Closed {clock(e.closed_at)}{finalMail ? ` · ${finalMail.subject} sent to ${e.host_email}` : ""}</>
              : <>Closes {clock(e.close_at)} · <b>{leftText(e.close_at - now)}</b> left</>}
          </p>
          <p className="ph-meta">
            <span className={"pill " + (live ? "warn" : "ok")}>{live ? "Collecting replies" : "Closed"}</span>
            <span>Host {e.host_email}</span><span>Capacity {e.capacity}</span><span>Reminder gap {e.gap_min} min</span><span>Window {e.window_min} min</span>
          </p>
        </div>
        <div className="ph-actions">
          {!confirmDel ? (
            <button className="btn ghost danger" onClick={() => setConfirmDel(true)}><Trash2 size={15} strokeWidth={1.75} aria-hidden />Delete event</button>
          ) : (
            <div className="confirm" role="group" aria-label="Confirm delete">
              <span>Delete {id} with all its guests, emails and alerts? This cannot be undone.</span>
              <button className="btn danger solid" onClick={del}>Delete {id}</button>
              <button className="btn ghost" onClick={() => setConfirmDel(false)}>Keep it</button>
            </div>
          )}
        </div>
      </header>

      {flash && (
        <div className="okbox flash" role="status">
          <b>Started {flash.eventId}.</b> Invitations are going out to {flash.guestCount} guests. Replies appear here as they come in.
          <button className="btn ghost icon push" onClick={onDismissFlash} aria-label="Dismiss"><X size={14} aria-hidden /></button>
          {flash.warnings.length > 0 && <div className="warnbox"><b>Warnings</b><ul>{flash.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
        </div>
      )}
      {e.warnings.length > 0 && !flash && <div className="warnbox"><ul>{e.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}

      <Progress steps={progressOf(ev, messages, now)} />

      <nav className="sectnav" aria-label="Event sections">
        {SECTIONS.map(({ s, label, icon: Icon }) => (
          <a key={s} href={hrefOf({ k: "event", id, s })} className={section === s ? "on" : ""} aria-current={section === s ? "page" : undefined}>
            <Icon size={16} strokeWidth={1.75} aria-hidden />{label}
            {s === "guests" && <span className="cnt">{ev.counts.invited}</span>}
          </a>
        ))}
      </nav>

      <div className="evbody">
        <div className="evmain">
          {section === "seating" && <SeatingSection ev={ev} messages={messages} onChange={onChange} focus={focus} />}
          {section === "guests" && <GuestsSection ev={ev} onOpen={(g) => onOpen(id, g)} />}
          {section === "mail" && <MailSection ev={ev} messages={messages} onChange={onChange} />}
          {section === "final" && <FinalSection ev={ev} messages={messages} />}
        </div>
        <AttentionRail alerts={mine} events={events} onChange={onChange} onOpen={onOpen} />
      </div>
    </div>
  );
}

function GuestsSection({ ev, onOpen }: { ev: EventView; onOpen: (guestId: string) => void }) {
  return (
    <section className="glass panel tblwrap" aria-label="Guests">
      <table>
        <thead><tr><th>Guest</th><th>Status</th><th>Plus-ones</th><th>Seats</th><th>Dietary</th><th>Reminders</th><th>Last reply</th><th><span className="sr">Open</span></th></tr></thead>
        <tbody>
          {ev.guests.map((g) => (
            <tr key={g.guest_id}>
              <td><b>{g.guest_id}</b> {g.name}{g.vip && <span className="vip">VIP</span>}<div className="muted">{g.email}</div></td>
              <td><span className={"st " + tone(g.status)}>{g.status}</span></td>
              <td>{g.answered === "yes" ? g.plus_ones : "—"}</td>
              <td>{g.seats ?? "—"}</td>
              <td>{[g.dietary_own && "own: " + g.dietary_own, g.dietary_pp && "plus-ones: " + g.dietary_pp].filter(Boolean).join(" · ") || "—"}</td>
              <td>{g.reminders_sent} of 2</td>
              <td>{fmt(g.last_reply_at)}</td>
              <td><button className="linkbtn" onClick={() => onOpen(g.guest_id)}>Thread</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function MailSection({ ev, messages, onChange }: { ev: EventView; messages: Msg[]; onChange: () => void }) {
  // Start on the first guest, so the view never flashes the host inbox first.
  const [gid, setGid] = useState(() => ev.guests[0]?.guest_id ?? "");
  const [showHost, setShowHost] = useState(false);
  const guests = ev.guests;
  useEffect(() => {
    if (guests.length && !guests.find((g) => g.guest_id === gid)) setGid(guests[0].guest_id);
  }, [guests, gid]);
  const hostCount = useMemo(() => messages.filter((m) => m.event_id === ev.event.event_id && m.guest_id === null).length, [messages, ev]);
  const g = guests.find((x) => x.guest_id === gid) ?? null;
  return (
    <div className="inbox">
      <nav className="glass glist" aria-label="Threads">
        <button className={showHost ? "on" : ""} aria-current={showHost ? "true" : undefined} onClick={() => setShowHost(true)}>
          <b>Host inbox</b><span>{hostCount} emails to {ev.event.host_email}</span>
        </button>
        {guests.map((x) => (
          <button key={x.guest_id} className={!showHost && x.guest_id === gid ? "on" : ""} aria-current={!showHost && x.guest_id === gid ? "true" : undefined}
            onClick={() => { setShowHost(false); setGid(x.guest_id); }}>
            <b>{x.guest_id}</b> {x.name} {x.vip && <span className="vip">VIP</span>}
            <span className={"st " + tone(x.status)}>{x.status}</span>
          </button>
        ))}
      </nav>
      <ThreadView ev={ev} guest={showHost ? null : g} messages={messages} onChange={onChange} />
    </div>
  );
}

function FinalSection({ ev, messages }: { ev: EventView; messages: Msg[] }) {
  const mail = messages.find((m) => m.event_id === ev.event.event_id && m.kind === "final_headcount");
  const lines = ev.lines.map((l) => `${l.guest_id} | ${l.status} | ${l.seats}`).join("\n");
  return (
    <section className="glass panel finalview">
      {mail ? (
        <>
          <h2>{mail.subject}</h2>
          <p className="muted">Sent {fmt(mail.created_at)} to {mail.to_addr}. The planner forwards it to the caterer by hand.</p>
          <pre className="mono" tabIndex={0} aria-label="Final headcount email">{mail.body}</pre>
        </>
      ) : (
        <>
          <h2>Provisional lines</h2>
          <p className="muted">The Final headcount is sent to {ev.event.host_email} once, when the window closes at {clock(ev.event.close_at)}. Until then it looks like this:</p>
          <pre className="mono" tabIndex={0} aria-label={`Guest lines, ${ev.lines.length} guests`}>{lines}</pre>
        </>
      )}
    </section>
  );
}
/** One conversation: the host inbox (guest = null) or a guest's thread with the reply box. */
function ThreadView({ ev, guest, messages, onChange, onClose, drawer }: { ev: EventView; guest: GuestView | null; messages: Msg[]; onChange: () => void; onClose?: () => void; drawer?: boolean }) {
  const [text, setText] = useState("");
  const panel = useRef<HTMLElement>(null);
  // As a drawer, take focus when it opens (or switches guest) so keyboard and screen-reader users land in it.
  useEffect(() => { if (drawer) panel.current?.focus(); }, [drawer, guest?.guest_id]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const list = useMemo(
    () => messages.filter((m) => m.event_id === ev.event.event_id && m.guest_id === (guest ? guest.guest_id : null)),
    [messages, ev, guest],
  );
  async function send() {
    if (!text.trim() || !guest) return;
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/reply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventId: ev.event.event_id, guestId: guest.guest_id, text }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "failed");
      setText("");
    } catch (e) { setErr(e instanceof Error ? e.message : "failed"); }
    finally { setBusy(false); onChange(); }
  }
  const party = guest ? ev.lines.find((l) => l.guest_id === guest.guest_id) : null;
  return (
    <section ref={panel} className={"glass thread" + (drawer ? " drawer" : "")} tabIndex={drawer ? -1 : undefined}
      role={drawer ? "dialog" : undefined} aria-modal={drawer ? false : undefined} aria-label={drawer && guest ? `Thread with ${guest.name}` : undefined}>
      <div className="thhead">
        <div>
          <h2>{guest ? `${guest.name} · ${guest.guest_id}` : `Host inbox · ${ev.event.host_email}`}</h2>
          <small>{guest ? <>{guest.email} · {guest.status}{party && party.seats > 0 ? ` · ${party.seats} seat${party.seats === 1 ? "" : "s"}` : ""}</> : "Final headcount, escalations and host decisions"}</small>
        </div>
        {onClose && <button className="btn ghost icon" onClick={onClose} aria-label="Close thread"><X size={16} aria-hidden /></button>}
      </div>
      <div className="msgs" tabIndex={0} role="log" aria-label={guest ? `Emails with ${guest.name}` : "Emails to the host"}>
        {list.length === 0 && <div className="muted">No emails yet.</div>}
        {list.map((m) => <MsgView key={m.id} m={m} />)}
      </div>
      {guest && (
        <div className="composer">
          <label htmlFor={"reply-" + guest.guest_id}>Reply as {guest.name}</label>
          <div className="row">
            <textarea id={"reply-" + guest.guest_id} value={text} onChange={(e) => setText(e.target.value)} placeholder='e.g. "Yes, I will come with my wife. She is vegetarian."' />
            <button className="btn" disabled={busy || !text.trim()} onClick={send}>{busy ? "Reading with Gemini…" : "Send reply as guest"}</button>
          </div>
          {err && <div className="err">{err}</div>}
        </div>
      )}
    </section>
  );
}

function MsgView({ m }: { m: Msg }) {
  const r = m.reading as null | { status: string; plus_ones: number | null; plus_one_basis: string | null; dietary_own: string | null; dietary_plus_ones: string | null; needs_host_review: boolean; reason: string; source?: string };
  return (
    <div className={"msg " + m.direction}>
      <div className="meta">
        <span>{m.direction === "out" ? `To ${m.to_addr}` : `From ${m.from_addr}`}</span>
        <span>{fmt(m.created_at)}</span>
        <span>{m.kind.replace(/_/g, " ")}</span>
        {m.direction === "out" && <span className={"pill " + (m.delivery === "sent" ? "ok" : m.delivery === "failed" ? "bad" : "warn")} title={m.delivery_note ?? ""}>{m.delivery.replace(/_/g, " ")}</span>}
      </div>
      <div className="subj">{m.subject}</div>
      <div className="body">{m.body}</div>
      {r && (
        <div className="reading">
          <b>Gemini’s reading</b>{r.source === "fallback" ? " (fallback reader)" : ""}: <code>{r.status}</code>
          {" · plus-ones "}<code>{r.plus_ones ?? "none stated"}</code>{r.plus_one_basis ? ` (${r.plus_one_basis})` : ""}
          {" · dietary "}<code>{r.dietary_own ?? "—"}</code>{r.dietary_plus_ones ? <> / plus-ones <code>{r.dietary_plus_ones}</code></> : null}
          {" · host review "}<code>{r.needs_host_review ? "yes" : "no"}</code>
          <div className="muted">{r.reason}</div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Headcount (seat map)
const TILE: Record<SeatKind, { fill: string; stroke: string; dash?: string }> = {
  guest: { fill: "var(--basil)", stroke: "var(--basil)" },
  plus: { fill: "var(--basil-t)", stroke: "var(--basil)" },
  vip: { fill: "var(--brass)", stroke: "var(--brass)" },
  vipplus: { fill: "var(--brass-t)", stroke: "var(--brass)" },
  free: { fill: "rgba(255,255,255,.6)", stroke: "#7d8b82", dash: "3 3" },
};

function SeatTile({ x, y, rot, kind, scale, closed, held }: { x: number; y: number; rot: number; kind: SeatKind | "held"; scale: number; closed: boolean; held?: boolean }) {
  const t = held ? { fill: "rgba(255,255,255,.85)", stroke: "var(--act)", dash: "3 3" } : kind === "free" && closed ? { fill: "rgba(255,255,255,.45)", stroke: "rgba(20,35,26,.22)" } : TILE[kind as SeatKind];
  const solidBack = kind !== "free" && !held;
  return (
    <g transform={`translate(${x} ${y}) rotate(${rot}) scale(${scale})`}>
      <rect x={-13} y={-23} width={26} height={4} rx={2} fill={solidBack ? t.stroke : "none"} stroke={t.stroke} strokeWidth={1.2} strokeDasharray={t.dash} />
      <rect x={-17} y={-16} width={34} height={34} rx={10} fill={t.fill} stroke={t.stroke} strokeWidth={1.5} strokeDasharray={t.dash} />
    </g>
  );
}

type Held = { guest_id: string; name: string; party: number };

const HELD_SHOWN = 8;
const heldWidth = (h: Held) => 60 + Math.min(h.party, HELD_SHOWN) * 26 + 190;

/** A party waiting on the host: empty dashed chairs outside the seats, clickable to open the guest. */
function HeldParty({ h, x, y, onSelect }: { h: Held; x: number; y: number; onSelect: (id: string) => void }) {
  const shown = Math.min(h.party, HELD_SHOWN);
  const w = heldWidth(h);
  const tx = x + 32 + shown * 26 + 8;
  return (
    <g role="button" tabIndex={0} aria-label={`${h.guest_id} · party of ${h.party} held for your decision`} className="seat clickable held"
      onClick={() => onSelect(h.guest_id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(h.guest_id); } }}>
      <rect x={x} y={y} width={w} height={54} rx={27} className="heldbox" />
      {Array.from({ length: shown }, (_, i) => <SeatTile key={i} x={x + 30 + i * 26} y={y + 29} rot={0} kind="free" held scale={0.5} closed={false} />)}
      <title>{`${h.name}: party of ${h.party}, held for your decision`}</title>
      <text className="gh"><tspan x={tx} y={y + 24}>{`${h.guest_id} · party of ${h.party} `}</tspan><tspan x={tx} y={y + 41} className="gs">held for your decision</tspan></text>
    </g>
  );
}

function SeatMap({ ev, selected, onSelect }: { ev: EventView; selected: string | null; onSelect: (id: string) => void }) {
  const byId = new Map(ev.guests.map((g) => [g.guest_id, g]));
  const lineById = new Map(ev.lines.map((l) => [l.guest_id, l]));
  const parties = ev.seatOrder.map((id) => ({ guest_id: id, vip: !!byId.get(id)?.vip, seats: lineById.get(id)?.seats ?? 0 }));
  const seats = buildSeats(ev.event.capacity, parties);
  const closed = ev.isFinal;
  const held: Held[] = closed ? [] : ev.guests.filter((g) => g.status.startsWith("HOLD")).map((g) => ({ guest_id: g.guest_id, name: g.name, party: g.plus_ones + 1 }));
  // Accessible names start with the text shown on the seat (WCAG 2.5.3, label in name).
  const label = (s: Seat) => {
    if (!s.guest_id) return `${closed ? "empty" : "free"}, seat ${s.n}`;
    const g = byId.get(s.guest_id);
    const who = `${s.guest_id} ${g?.name ?? ""}`.trim();
    return s.own ? `${who}${g?.vip ? ", VIP" : ""}, seat ${s.n}` : `+${s.plusIndex} with ${who}, seat ${s.n}`;
  };
  const interactive = (s: Seat) => s.guest_id
    ? { role: "button", tabIndex: 0, "aria-label": label(s), "data-seat": s.n, "data-guest": s.guest_id, onClick: () => onSelect(s.guest_id!), onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s.guest_id!); } }, className: "seat clickable" + (selected && selected !== s.guest_id ? " dim" : "") + (selected === s.guest_id ? " sel" : "") }
    : { role: "img", "aria-label": label(s), "data-seat": s.n, className: "seat" + (selected ? " dim" : "") };

  if (layoutFor(ev.event.capacity) === "table") {
    const L = tableLayout(ev.event.capacity);
    const heldY = L.table.y + L.table.h + 140;
    const height = held.length ? heldY + held.length * 64 + 10 : L.height;
    return (
      <svg className="map" viewBox={`0 0 ${L.width} ${height}`} role="group" aria-label={`Seat map: ${ev.seatsUsed} of ${ev.event.capacity} seats`}>
        <rect x={L.table.x} y={L.table.y} width={L.table.w} height={L.table.h} rx={L.table.h / 2} className="tablesurf" />
        <text x={L.table.x + L.table.w / 2} y={L.table.y + L.table.h / 2 - 6} className="tt">{ev.event.event_name} · {ev.event.capacity} seats</text>
        <text x={L.table.x + L.table.w / 2} y={L.table.y + L.table.h / 2 + 16} className="ts">seated in priority order: VIPs at the head, then reply order</text>
        <text x={L.positions[0]?.x} y={L.table.y + L.table.h + 30} className="hd">HEAD</text>
        {seats.map((s, i) => {
          const p = L.positions[i];
          const g = s.guest_id ? byId.get(s.guest_id) : null;
          return (
            <g key={s.n} className={"seatwrap" + (selected && selected !== s.guest_id ? " dim" : "")}>
              <g {...interactive(s)}>
                <title>{label(s)}</title>
                <SeatTile x={p.x} y={p.y} rot={p.rot} kind={s.kind} scale={1.32} closed={closed} />
                <text x={p.x} y={p.y + 5} className={s.kind === "vip" || s.kind === "guest" ? "lbl on" : "lbl"}>
                  {s.guest_id ? (s.own ? s.guest_id : `+${s.plusIndex}`) : closed ? "empty" : "free"}
                </text>
                {s.kind === "vip" && g && (
                  <g aria-hidden>
                    <circle cx={p.x + 22} cy={p.y - 22} r={11.5} className="badge-disc" />
                    <Crown x={p.x + 22 - 7} y={p.y - 22 - 7} width={14} height={14} strokeWidth={2.2} className="brass" />
                  </g>
                )}
              </g>
              <text x={p.x} y={p.y + 60} className="sn" aria-hidden>S{s.n}</text>
            </g>
          );
        })}
        {held.map((h, k) => <HeldParty key={h.guest_id} h={h} x={40} y={heldY + k * 64} onSelect={onSelect} />)}
      </svg>
    );
  }

  // Open hall
  const H = hallLayout(ev.event.capacity);
  const runs: { gid: string; vip: boolean; row: number; x1: number; x2: number; y: number }[] = [];
  seats.forEach((s, i) => {
    if (!s.guest_id) return;
    const p = H.positions[i];
    const last = runs[runs.length - 1];
    if (last && last.gid === s.guest_id && last.row === p.row) { last.x1 = Math.min(last.x1, p.x); last.x2 = Math.max(last.x2, p.x); }
    else runs.push({ gid: s.guest_id, vip: s.kind === "vip" || s.kind === "vipplus", row: p.row, x1: p.x, x2: p.x, y: p.y });
  });
  // VIP zone: one band per row, covering exactly the VIP seats in that row.
  const vipBands = new Map<number, { x1: number; x2: number; y: number }>();
  seats.forEach((s, i) => {
    if (s.kind !== "vip" && s.kind !== "vipplus") return;
    const p = H.positions[i];
    const b = vipBands.get(p.row);
    if (b) { b.x1 = Math.min(b.x1, p.x); b.x2 = Math.max(b.x2, p.x); } else vipBands.set(p.row, { x1: p.x, x2: p.x, y: p.y });
  });
  const heldY = H.height + 16;
  const height = held.length ? heldY + held.length * 64 + 10 : H.height + 20;
  return (
    <svg className="map" viewBox={`0 0 ${H.width} ${height}`} role="group" aria-label={`Seat map: ${ev.seatsUsed} of ${ev.event.capacity} seats`}>
      <rect x={H.width / 2 - 200} y={40} width={400} height={38} rx={19} className="tablesurf" />
      <text x={H.width / 2} y={64} className="tt small">Head of the hall</text>
      {[...vipBands.values()].map((b, i) => (
        <rect key={i} x={b.x1 - 26} y={b.y - 22} width={b.x2 - b.x1 + 52} height={44} rx={22} className="vipzone" />
      ))}
      {vipBands.size > 0 && <text x={[...vipBands.values()][0].x1 - 32} y={[...vipBands.values()][0].y + 4} className="hd end">VIP</text>}
      {runs.filter((r) => r.x2 > r.x1).map((r, i) => (
        <rect key={i} x={r.x1 - 19} y={r.y - 19} width={r.x2 - r.x1 + 38} height={38} rx={19}
          className={"capsule" + (r.vip ? " vipc" : "") + (selected === r.gid ? " sel" : "")} />
      ))}
      {seats.map((s, i) => {
        const p = H.positions[i];
        return (
          <g key={s.n} {...interactive(s)}>
            <title>{label(s)}</title>
            <SeatTile x={p.x} y={p.y} rot={p.rot} kind={s.kind} scale={0.56} closed={closed} />
          </g>
        );
      })}
      <text x={H.width / 2} y={H.height - 8} className="ts">Entrance</text>
      {held.map((h, k) => <HeldParty key={h.guest_id} h={h} x={H.width / 2 - heldWidth(h) / 2} y={heldY + k * 64} onSelect={onSelect} />)}
    </svg>
  );
}

function SeatingSection({ ev, messages, onChange, focus }: { ev: EventView; messages: Msg[]; onChange: () => void; focus: { guestId: string; n: number } | null }) {
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { if (focus) setSel(focus.guestId); }, [focus]);
  useEffect(() => {
    if (!sel) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSel(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sel]);
  const lines = ev.lines.map((l) => `${l.guest_id} | ${l.status} | ${l.seats}`).join("\n");
  const selGuest = sel ? ev.guests.find((g) => g.guest_id === sel) ?? null : null;
  const waiting = ev.guests.filter((g) => !g.status.startsWith("ATTENDING") && !g.status.startsWith("YES") && !g.status.startsWith("DECLINED"));
  const declined = ev.guests.filter((g) => g.status.startsWith("DECLINED"));

  return (
    <div className="hc">
      <section className="glass stage" aria-label="Seat map">
        <div className="stagehead">
          <div className="count"><b>{ev.seatsUsed}</b><span>of {ev.event.capacity} seats · {ev.isFinal ? "final" : "provisional"}</span></div>
          <ul className="legend" aria-label="Legend">
            <li><i className="k-vip" />VIP</li><li><i className="k-guest" />Guest</li><li><i className="k-plus" />Plus-one</li><li><i className="k-free" />{ev.isFinal ? "Empty" : "Free"}</li>
          </ul>
        </div>
        <SeatMap ev={ev} selected={sel} onSelect={setSel} />
        <p className="note">
          {ev.isFinal ? "Seats are locked. The planner forwards the final list to the caterer by hand." : "Click a seat to open that guest’s thread. Seats are decided when the window closes."}
          {" "}<span className={"pill " + (ev.isFinal ? "ok" : "warn")}>{ev.ready}</span>
        </p>
      </section>

      {selGuest && <ThreadView ev={ev} guest={selGuest} messages={messages} onChange={onChange} onClose={() => setSel(null)} drawer />}

      <div className="under">
        <section className="glass panel">
          <h2>Guest lines</h2>
          <pre className="mono" tabIndex={0} aria-label={`Guest lines, ${ev.lines.length} guests`}>{lines}</pre>
          <div className="diet">
            <b>Dietary (seated)</b>
            {Object.keys(ev.dietary ?? {}).length === 0 ? <span className="muted">None so far</span> : Object.entries(ev.dietary ?? {}).map(([k, n]) => <span key={k} className="chip">{k} {n}</span>)}
          </div>
        </section>
        {(waiting.length > 0 || declined.length > 0) && (
          <section className="glass panel notseated" aria-label="Not seated">
            {waiting.length > 0 && <h2>Not seated</h2>}
            {waiting.map((g) => (
              <button key={g.guest_id} className={"who" + (g.vip ? " vipo" : "")} onClick={() => setSel(g.guest_id)}>
                <b>{g.guest_id} {g.name}{g.vip && <span className="vip">VIP</span>}</b><span>{g.status}</span>
              </button>
            ))}
            {declined.length > 0 && <h2>Declined · never emailed again</h2>}
            {declined.map((g) => (
              <button key={g.guest_id} className="who mu" onClick={() => setSel(g.guest_id)}><b>{g.guest_id} {g.name}</b><span>{g.status}</span></button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- attention
/** First quoted line of an alert's detail, e.g. the guest's own words. */
function quoteOf(detail: string): string | null {
  const m = detail.match(/"([^"\n]{1,140})"/);
  return m ? m[1] : null;
}

/** One open decision: what happened, the guest's words, and the three answers. */
function DecisionItem({ a, vip, onChange, onOpen, showEvent }: { a: Alert; vip: boolean; onChange: () => void; onOpen: (evId: string, guestId: string | null) => void; showEvent: boolean }) {
  const [msg, setMsg] = useState("");
  const q = quoteOf(a.detail);
  async function decide(d: string) { setMsg(await decideAlert(a.id, d)); onChange(); }
  return (
    <article className={"att-item" + (vip ? " vipitem" : "")}>
      <div className="att-meta">
        {vip && <span className="vip">VIP</span>}
        <span className={"pill " + (a.status === "held" ? "warn" : "bad")}>{a.status === "held" ? "Held" : "Decide"}</span>
        {showEvent && <span>{a.event_id}</span>}<span>{clock(a.created_at)}</span>
      </div>
      <strong>{a.title}</strong>
      {q && <p className="quote">“{q}”</p>}
      <div className="row">
        <button className="btn sm" onClick={() => decide("accept")}>Accept</button>
        <button className="btn ghost sm" onClick={() => decide("hold")}>Hold</button>
        <button className="btn ghost danger sm" onClick={() => decide("decline")}>Decline</button>
        {a.guest_id && <button className="linkbtn push" onClick={() => onOpen(a.event_id, a.guest_id)}>Open</button>}
      </div>
      {msg && <p className="muted small">{msg}</p>}
    </article>
  );
}

/** Right-hand rail on an event page: that event's open decisions and notes. */
function AttentionRail({ alerts, events, onChange, onOpen }: { alerts: Alert[]; events: EventView[]; onChange: () => void; onOpen: (evId: string, guestId: string | null) => void }) {
  const isVip = vipTest(events);
  const byPriority = (a: Alert, b: Alert) => Number(isVip(b)) - Number(isVip(a)) || b.created_at - a.created_at;
  const decisions = alerts.filter(isOpenAlert).sort(byPriority);
  const notes = alerts.filter((a) => !a.needs_decision).sort(byPriority).slice(0, 6);
  return (
    <aside className={"attention glass" + (decisions.length === 0 && notes.length === 0 ? " quiet" : "")} aria-label="Needs your attention">
      <h2><Bell size={17} strokeWidth={1.75} aria-hidden /> Needs your attention {decisions.length > 0 && <span className="badge">{decisions.length}</span>}</h2>
      {decisions.length === 0 && <p className="muted calm">Nothing to decide for this event. VIP escalations, late replies and large parties appear here.</p>}
      {decisions.map((a) => <DecisionItem key={a.id} a={a} vip={isVip(a)} onChange={onChange} onOpen={onOpen} showEvent={false} />)}
      {notes.length > 0 && (
        <>
          <h3>For your notes</h3>
          {notes.map((a) => (
            <button key={a.id} className="att-note" onClick={() => onOpen(a.event_id, a.guest_id)}>
              <span className="att-meta">{isVip(a) && <span className="vip">VIP</span>}<span>{clock(a.created_at)}</span></span>
              <span className="t">{a.title}</span>
            </button>
          ))}
        </>
      )}
    </aside>
  );
}

/** Every event's open decisions first (VIPs on top), then the VIP watch and the history. */
function AttentionPage({ alerts, events, onChange, onOpen }: { alerts: Alert[]; events: EventView[]; onChange: () => void; onOpen: (evId: string, guestId: string | null) => void }) {
  const known = new Set(events.map((e) => e.event.event_id));
  const mine = alerts.filter((a) => known.has(a.event_id));
  const isVip = vipTest(events);
  const byPriority = (a: Alert, b: Alert) => Number(isVip(b)) - Number(isVip(a)) || b.created_at - a.created_at;
  const open = mine.filter(isOpenAlert).sort(byPriority);
  const history = mine.filter((a) => !isOpenAlert(a)).sort((a, b) => b.created_at - a.created_at);
  const vipGuests = events.flatMap((e) => e.guests.filter((g) => g.vip).map((g) => ({ e, g })));

  return (
    <>
      <PageHead title="Needs your attention" sub={open.length ? `${open.length} decision${open.length === 1 ? "" : "s"} waiting, VIPs first` : "Nothing is waiting for you."} />
      <section className="decisions" aria-label="Open decisions">
        {open.length === 0 && <div className="glass panel empty">No open decisions. VIP escalations, late replies, parties over 4 plus-ones and unusual replies land here, VIPs first.</div>}
        {open.map((a) => <DecisionItem key={a.id} a={a} vip={isVip(a)} onChange={onChange} onOpen={onOpen} showEvent />)}
      </section>
      <section className="glass panel">
        <h2><Crown size={18} strokeWidth={1.75} className="brass" aria-hidden /> VIP watch</h2>
        <p className="muted">VIPs are seated first and escalated to you before anyone else.</p>
        {vipGuests.length === 0 ? (
          <p className="muted">No VIP guests yet. Upload an event with VIPs (vip = Yes) and they are tracked here live.</p>
        ) : (
          <div className="tblwrap">
            <table>
              <thead><tr><th>Event</th><th>VIP</th><th>Status</th><th>Plus-ones</th><th>Reminders</th><th>Last reply</th><th>Watch</th></tr></thead>
              <tbody>
                {vipGuests.map(({ e, g }) => {
                  const silent = g.status === "NO REPLY YET";
                  const closed = e.event.status === "closed";
                  const flag = closed && g.status === "NO_REPLY" ? "Not counted, host decides" : silent && g.reminders_sent >= 1 ? "No reply after reminder" : g.status.startsWith("UNCLEAR") ? "Still unclear" : g.status.startsWith("HOLD") ? "Needs your decision" : "";
                  return (
                    <tr key={e.event.event_id + g.guest_id} className={flag ? "flag" : ""}>
                      <td><a href={hrefOf({ k: "event", id: e.event.event_id, s: "seating" })}>{e.event.event_id}</a></td>
                      <td><b>{g.guest_id}</b> {g.name}</td>
                      <td>{g.status}</td>
                      <td>{g.answered === "yes" ? g.plus_ones : "—"}</td>
                      <td>{g.reminders_sent} of 2</td>
                      <td>{fmt(g.last_reply_at)}</td>
                      <td>{flag ? <b className="actc">{flag}</b> : <span className="muted">OK</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {history.length > 0 && (
        <section className="glass panel history" aria-label="History">
          <h2>History</h2>
          <ul>
            {history.map((a) => (
              <li key={a.id}>
                <span className="att-meta">{isVip(a) && <span className="vip">VIP</span>}<span className={"pill " + (a.status === "accepted" ? "ok" : a.status === "declined" ? "" : "warn")}>{a.needs_decision ? a.status : "info"}</span><span>{fmt(a.created_at)}</span></span>
                <span className="t">{a.event_id} · {a.title}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------- uploads
type UploadRow = { id: number; created_at: number; filename: string; event_id: string | null; ok: boolean; errors: string[]; warnings: string[]; host_notified: boolean };

function UploadsPage({ uploads, messages, go }: { uploads: State["uploads"]; messages: Msg[]; go: (v: View) => void }) {
  const rows = uploads as unknown as UploadRow[];
  const rejected = messages.filter((m) => m.kind === "file_rejected");
  return (
    <>
      <PageHead title="Uploads" sub={rows.length ? `${rows.filter((u) => u.ok).length} started · ${rows.filter((u) => !u.ok).length} rejected` : "Every uploaded file and what happened to it."}>
        <button className="btn" onClick={() => go({ k: "new" })}><Plus size={15} strokeWidth={2} aria-hidden />New event</button>
      </PageHead>
      {rows.length === 0 && <div className="glass panel empty">No files uploaded yet.</div>}
      <div className="stack">
        {rows.map((u) => (
          <section className="glass panel upl" key={u.id} aria-label={u.filename || "file"}>
            <div className="alhead">
              <b>{u.filename || "file"} {u.event_id && <span className="muted">({u.event_id})</span>}</b>
              <span className="row"><span className={"pill " + (u.ok ? "ok" : "bad")}>{u.ok ? "Started" : "Rejected"}</span><span className="muted">{fmt(u.created_at)}</span></span>
            </div>
            {!u.ok && <div className="errbox"><ul>{u.errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
            {u.warnings.length > 0 && <div className="warnbox"><ul>{u.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
            {!u.ok && <p className="muted">{u.host_notified ? "The host was emailed the problems." : "No valid host email in the file, so the host was not emailed."} Nothing was sent to guests.</p>}
          </section>
        ))}
        {rejected.length > 0 && <section className="glass panel"><h2>“File rejected” emails sent to hosts</h2>{rejected.map((m) => <MsgView key={m.id} m={m} />)}</section>}
      </div>
    </>
  );
}

/** Backend scheduler heartbeat: when /api/tick last ran and who called it. Stale after 2 minutes. */
function SchedulerStatus({ s }: { s: State["scheduler"] }) {
  const age = s ? Math.max(0, Math.round((Date.now() - s.lastAt) / 1000)) : null;
  const stale = age === null || age > 120;
  const ago = age === null ? "" : age < 60 ? `${age}s ago` : `${Math.floor(age / 60)}m ago`;
  return (
    <div className={"sched" + (stale ? " stale" : "")} role="status" title={s ? `Last tick called by ${s.source}` : "The backend scheduler has not run yet"}>
      <span className="dot" aria-hidden />
      <span>{age === null ? "Scheduler: not run yet" : `Scheduler ran ${ago}`}</span>
      {s && <small>{s.source}</small>}
    </div>
  );
}
