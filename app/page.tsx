"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Armchair, Bell, CalendarDays, Crown, Mail, TriangleAlert, Upload as UploadIcon, Users, X,
  type LucideIcon,
} from "lucide-react";
import type { buildState } from "@/lib/state";
import { buildSeats, hallLayout, layoutFor, tableLayout, type Seat, type SeatKind } from "@/lib/core/seatmap";

type State = Awaited<ReturnType<typeof buildState>>;
type EventView = State["events"][number];
type GuestView = EventView["guests"][number];
type Msg = State["messages"][number];
type Alert = State["alerts"][number];

const TABS = ["Upload", "Events", "Guests", "Mail threads", "Host alerts", "Headcount", "Errors"] as const;
type Tab = (typeof TABS)[number];
const TAB_ICON: Record<Tab, LucideIcon> = {
  Upload: UploadIcon, Events: CalendarDays, Guests: Users, "Mail threads": Mail,
  "Host alerts": Bell, Headcount: Armchair, Errors: TriangleAlert,
};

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

export default function Page() {
  const [tab, setTab] = useState<Tab>("Upload");
  const [state, setState] = useState<State | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [eventId, setEventId] = useState<string>("");
  const [skew, setSkew] = useState(0);
  const [, setTickN] = useState(0);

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
  useEffect(() => {
    if (events.length && !events.find((e) => e.event.event_id === eventId)) setEventId(events[0].event.event_id);
    if (!events.length && eventId) setEventId("");
  }, [events, eventId]);
  const cur = events.find((e) => e.event.event_id === eventId) ?? null;
  const pendingAlerts = (state?.alerts ?? []).filter((a) => a.needs_decision && (a.status === "pending" || a.status === "held")).length;
  const now = Date.now() + skew;
  const showPicker = tab !== "Upload" && tab !== "Errors" && tab !== "Events" && events.length > 0;
  // A sidebar item asks to open one guest on the seat map.
  const [focus, setFocus] = useState<{ guestId: string; n: number } | null>(null);
  const openGuest = (evId: string, guestId: string | null) => {
    setEventId(evId);
    setTab("Headcount");
    if (guestId) setFocus((f) => ({ guestId, n: (f?.n ?? 0) + 1 }));
  };

  return (
    <div className="app">
      <header className="top">
        <div className="brand">Basil <span>&amp;</span> Brass<small>RSVP agent</small></div>
        <nav className="tabs glass" aria-label="Sections">
          {TABS.map((t) => {
            const Icon = TAB_ICON[t];
            return (
              <button key={t} className={tab === t ? "on" : ""} aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)}>
                <Icon size={16} strokeWidth={1.75} aria-hidden />
                {t}
                {t === "Host alerts" && pendingAlerts > 0 && <span className="badge">{pendingAlerts}</span>}
              </button>
            );
          })}
        </nav>
        <SchedulerStatus s={state?.scheduler ?? null} />
      </header>

      <div className="layout">
      <main>
        {loadErr && <div className="errbox">Could not load data: {loadErr}</div>}
        {showPicker && (
          <div className="picker">
            <label htmlFor="event-pick">Event</label>
            <select id="event-pick" value={eventId} onChange={(e) => setEventId(e.target.value)}>
              {events.map((e) => (
                <option key={e.event.event_id} value={e.event.event_id}>{e.event.event_id} · {e.event.event_name}</option>
              ))}
            </select>
            <span className="note">Mock mail: every email goes to one inbox. The caterer is never emailed.</span>
          </div>
        )}
        {tab === "Upload" && <UploadTab onDone={refresh} onStarted={setEventId} />}
        {tab === "Events" && <EventsTab events={events} now={now} onChange={refresh} onOpen={(id) => { setEventId(id); setTab("Headcount"); }} />}
        {tab === "Guests" && <GuestsTab ev={cur} />}
        {tab === "Mail threads" && <ThreadsTab ev={cur} messages={state?.messages ?? []} onChange={refresh} />}
        {tab === "Host alerts" && <AlertsTab alerts={state?.alerts ?? []} events={events} onChange={refresh} />}
        {tab === "Headcount" && <HeadcountTab ev={cur} now={now} messages={state?.messages ?? []} onChange={refresh} focus={focus} />}
        {tab === "Errors" && <ErrorsTab uploads={state?.uploads ?? []} messages={state?.messages ?? []} />}
      </main>
      <AttentionBar alerts={state?.alerts ?? []} events={events} onChange={refresh} onOpen={openGuest} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Upload
type UploadRes = { ok: boolean; event_id?: string; errors: string[]; warnings: string[]; hostNotified?: boolean; guestCount?: number };

function UploadTab({ onDone, onStarted }: { onDone: () => Promise<void>; onStarted: (eventId: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<UploadRes | null>(null);
  const [over, setOver] = useState(false);
  const [pick, setPick] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function send(file: File) {
    setBusy(true);
    setRes(null);
    let started: string | null = null;
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const j = (await r.json()) as UploadRes;
      setRes(j);
      if (j.ok && j.event_id) started = j.event_id;
    } catch (e) {
      setRes({ ok: false, errors: ["Could not reach the server: " + (e instanceof Error ? e.message : "unknown")], warnings: [] });
    } finally {
      // Load the new event first, then select it, so the selection is never reset to an older event.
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
    <section className="glass panel upload">
      <h2>Upload an event file</h2>
      <p className="muted">Two sheets: <b>Guests</b> (guest_id, name, email, vip) and <b>Event</b> (event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes of at most 120). If anything is wrong, nothing is sent to guests.</p>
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
        <UploadIcon size={22} strokeWidth={1.75} aria-hidden />
        <span>{busy ? "Checking and starting…" : "Drop the .xlsx here, or click to choose a file"}</span>
        <input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden
          onChange={(e) => { const f = e.target.files?.[0]; if (f) send(f); e.target.value = ""; }} />
      </div>
      <div className="row">
        <span className="muted">No file handy? Try a sample:</span>
        <select aria-label="Sample file" value={pick} disabled={busy} onChange={(e) => setPick(e.target.value)}>
          <option value="">Choose a sample file…</option>
          {SAMPLES.map(([f, d]) => <option key={f} value={f}>{f.replace(".xlsx", "")} — {d}</option>)}
        </select>
        <button className="btn" disabled={busy || !pick} onClick={() => runSample(pick)}>Run sample</button>
        {pick ? <a className="btn ghost" href={`/samples/${pick}`} download>Download</a> : <span className="btn ghost" aria-disabled="true">Download</span>}
      </div>
      {res && res.ok && (
        <div className="okbox">
          <b>Started {res.event_id}.</b> Invitations are going out to {res.guestCount} guests. Open Headcount or Mail threads to follow along.
          {res.warnings.length > 0 && (<div className="warnbox"><b>Warnings</b><ul>{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>)}
        </div>
      )}
      {res && !res.ok && (
        <div className="errbox">
          <b>This file was rejected. Nothing was sent to guests.</b>
          {res.hostNotified ? " The host has been emailed." : " No valid host email was found, so only this dashboard shows the problem."}
          <ul>{res.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          {res.warnings.length > 0 && <div className="warnbox"><ul>{res.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- Events
function EventsTab({ events, now, onChange, onOpen }: { events: EventView[]; now: number; onChange: () => void; onOpen: (id: string) => void }) {
  if (!events.length) return <div className="glass panel empty">No events yet. Upload a file on the Upload tab and its seat map appears here.</div>;
  async function del(id: string) {
    if (!confirm(`Delete ${id} and all its guests, emails and alerts? This cannot be undone.`)) return;
    await fetch(`/api/events/${encodeURIComponent(id)}`, { method: "DELETE" });
    onChange();
  }
  return (
    <div className="cards">
      {events.map((e) => {
        const left = e.event.close_at - now;
        const pct = Math.min(100, Math.round((e.seatsUsed / e.event.capacity) * 100));
        return (
          <article className="glass panel event" key={e.event.event_id}>
            <div className="evhead">
              <div><small>{e.event.event_id}</small><h3>{e.event.event_name}</h3></div>
              <span className={"pill " + (e.event.status === "running" ? "warn" : "ok")}>{e.event.status === "running" ? "RSVP open" : "Closed"}</span>
            </div>
            <div className="evnum"><b>{e.seatsUsed}</b> of {e.event.capacity} seats {e.isFinal ? "· final" : "· provisional"}</div>
            <div className="meter" aria-hidden><div style={{ width: pct + "%" }} /></div>
            <p className="muted">
              {e.event.status === "running" ? <>Time left <b>{leftText(left)}</b> · closes {fmt(e.event.close_at)}</> : <>Closed {fmt(e.event.closed_at)}</>}
            </p>
            <p className="muted">Host {e.event.host_email} · gap {e.event.gap_min} min · window {e.event.window_min} min</p>
            <p className="muted">
              {e.counts.invited} invited · {e.counts.replied} replied · {e.counts.attending} attending · {e.counts.waitlisted} waitlisted · {e.counts.declined} declined · {e.counts.noReply} no reply
            </p>
            {e.event.warnings.length > 0 && <div className="warnbox"><ul>{e.event.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
            <div className="row">
              <button className="btn" onClick={() => onOpen(e.event.event_id)}>Open seat map</button>
              <button className="btn ghost danger push" onClick={() => del(e.event.event_id)}>Delete</button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Guests
function GuestsTab({ ev }: { ev: EventView | null }) {
  if (!ev) return <div className="glass panel empty">No event selected.</div>;
  return (
    <section className="glass panel tblwrap">
      <table>
        <thead><tr><th>ID</th><th>Name</th><th>Status</th><th>Plus-ones</th><th>Seats</th><th>Dietary</th><th>Reminders</th><th>Last reply</th></tr></thead>
        <tbody>
          {ev.guests.map((g) => (
            <tr key={g.guest_id}>
              <td className="id">{g.guest_id}</td>
              <td>{g.name}{g.vip && <span className="vip">VIP</span>}<div className="muted">{g.email}</div></td>
              <td><span className={"st " + tone(g.status)}>{g.status}</span></td>
              <td>{g.answered === "yes" ? g.plus_ones : "—"}</td>
              <td>{g.seats ?? "—"}</td>
              <td>{[g.dietary_own && "own: " + g.dietary_own, g.dietary_pp && "plus-ones: " + g.dietary_pp].filter(Boolean).join(" · ") || "—"}</td>
              <td>{g.reminders_sent} of 2</td>
              <td>{fmt(g.last_reply_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

// ---------------------------------------------------------------- Threads
function ThreadsTab({ ev, messages, onChange }: { ev: EventView | null; messages: Msg[]; onChange: () => void }) {
  const [gid, setGid] = useState("");
  const [showHost, setShowHost] = useState(false);
  const guests = ev?.guests ?? [];
  useEffect(() => {
    if (guests.length && !guests.find((g) => g.guest_id === gid)) setGid(guests[0].guest_id);
  }, [guests, gid]);
  const hostCount = useMemo(() => messages.filter((m) => ev && m.event_id === ev.event.event_id && m.guest_id === null).length, [messages, ev]);
  if (!ev) return <div className="glass panel empty">No event selected.</div>;
  const g = guests.find((x) => x.guest_id === gid) ?? null;

  return (
    <div className="inbox">
      <nav className="glass glist" aria-label="Threads">
        <button className={showHost ? "on" : ""} onClick={() => setShowHost(true)}>
          <b>Host inbox</b><span>{hostCount} emails to {ev.event.host_email}</span>
        </button>
        {guests.map((x) => (
          <button key={x.guest_id} className={!showHost && x.guest_id === gid ? "on" : ""} onClick={() => { setShowHost(false); setGid(x.guest_id); }}>
            <b>{x.guest_id}</b> {x.name} {x.vip && <span className="vip">VIP</span>}
            <span className={"st " + tone(x.status)}>{x.status}</span>
          </button>
        ))}
      </nav>
      <ThreadView ev={ev} guest={showHost ? null : g} messages={messages} onChange={onChange} />
    </div>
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

// ---------------------------------------------------------------- Alerts
function AlertCard({ a, vip, onChange }: { a: Alert; vip: boolean; onChange: () => void }) {
  const [msg, setMsg] = useState("");
  const open = a.needs_decision && a.status !== "accepted" && a.status !== "declined";
  async function decide(d: string) { setMsg(await decideAlert(a.id, d)); onChange(); }
  return (
    <article className={`glass alert ${a.status}${vip ? " vipcard" : ""}`}>
      <div className="alhead">
        <div>
          {vip && <span className="vip">VIP</span>}{" "}
          <span className={"pill " + (a.status === "pending" ? "bad" : a.status === "accepted" ? "ok" : "warn")}>{a.needs_decision ? a.status.toUpperCase() : "INFO"}</span>{" "}
          <b>{a.event_id}</b> · {a.title}
        </div>
        <span className="muted">{fmt(a.created_at)}</span>
      </div>
      <pre>{a.detail}</pre>
      {open && (
        <div className="row">
          <button className="btn" onClick={() => decide("accept")}>Accept</button>
          <button className="btn ghost" onClick={() => decide("hold")}>Hold</button>
          <button className="btn ghost danger push" onClick={() => decide("decline")}>Decline</button>
        </div>
      )}
      {msg && <div className="muted">{msg}</div>}
    </article>
  );
}

function AlertsTab({ alerts, events, onChange }: { alerts: Alert[]; events: EventView[]; onChange: () => void }) {
  const vipKeys = new Set(events.flatMap((e) => e.guests.filter((g) => g.vip).map((g) => `${e.event.event_id}|${g.guest_id}`)));
  const isVip = (a: Alert) =>
    a.type === "escalation" || a.type === "vip_over_capacity" || a.type === "vip_silence" || (!!a.guest_id && vipKeys.has(`${a.event_id}|${a.guest_id}`));
  const isOpen = (a: Alert) => a.needs_decision && (a.status === "pending" || a.status === "held");
  const vipOpen = alerts.filter((a) => isVip(a) && isOpen(a));
  const otherOpen = alerts.filter((a) => !isVip(a) && isOpen(a));
  const rest = alerts.filter((a) => !isOpen(a)).sort((a, b) => Number(isVip(b)) - Number(isVip(a)));
  const vipGuests = events.flatMap((e) => e.guests.filter((g) => g.vip).map((g) => ({ e, g })));

  return (
    <div className="stack">
      <section className="glass panel">
        <h2><Crown size={18} strokeWidth={1.75} className="brass" aria-hidden /> VIP watch</h2>
        <p className="muted">VIPs are seated first and escalated to you before anyone else.</p>
        {vipGuests.length === 0 ? (
          <div className="muted">No VIP guests yet. Upload an event with VIPs (vip = Yes) and they are tracked here live.</div>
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
                      <td>{e.event.event_id}</td>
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
      {vipOpen.length > 0 && <h3 className="sect">VIP: act on these first ({vipOpen.length})</h3>}
      {vipOpen.map((a) => <AlertCard key={a.id} a={a} vip onChange={onChange} />)}
      {otherOpen.length > 0 && <h3 className="sect">Other decisions ({otherOpen.length})</h3>}
      {otherOpen.map((a) => <AlertCard key={a.id} a={a} vip={false} onChange={onChange} />)}
      {rest.length > 0 && <h3 className="sect">Information and resolved</h3>}
      {rest.map((a) => <AlertCard key={a.id} a={a} vip={isVip(a)} onChange={onChange} />)}
      {alerts.length === 0 && <div className="glass panel empty">No open alerts. VIP escalations, late replies, parties over 4 plus-ones and unusual replies are listed here, VIPs first.</div>}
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

function HeadcountTab({ ev, now, messages, onChange, focus }: { ev: EventView | null; now: number; messages: Msg[]; onChange: () => void; focus: { guestId: string; n: number } | null }) {
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => setSel(null), [ev?.event.event_id]);
  useEffect(() => { if (focus) setSel(focus.guestId); }, [focus]);
  useEffect(() => {
    if (!sel) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSel(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sel]);
  if (!ev) return <div className="glass panel empty">No event selected. Upload a file to see its seat map.</div>;
  const lines = ev.lines.map((l) => `${l.guest_id} | ${l.status} | ${l.seats}`).join("\n");
  const selGuest = sel ? ev.guests.find((g) => g.guest_id === sel) ?? null : null;
  const waiting = ev.guests.filter((g) => !g.status.startsWith("ATTENDING") && !g.status.startsWith("YES") && !g.status.startsWith("DECLINED"));
  const declined = ev.guests.filter((g) => g.status.startsWith("DECLINED"));
  const finalMail = messages.find((m) => m.event_id === ev.event.event_id && m.kind === "final_headcount");

  return (
    <div className="hc">
      <section className="glass stage">
        <div className="stagehead">
          <div>
            <small>{ev.event.event_id}</small><h2>{ev.event.event_name}</h2>
            <p className="when">
              {ev.isFinal
                ? <>Closed {clock(ev.event.closed_at)}{finalMail ? ` · ${finalMail.subject} sent to ${ev.event.host_email}` : ""}</>
                : <>Closes {clock(ev.event.close_at)} · <b>{leftText(ev.event.close_at - now)}</b> left</>}
            </p>
          </div>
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
          <h3>Guest lines</h3>
          <pre className="mono" tabIndex={0} aria-label={`Guest lines, ${ev.lines.length} guests`}>{lines}</pre>
          <div className="diet">
            <b>Dietary (seated)</b>
            {Object.keys(ev.dietary ?? {}).length === 0 ? <span className="muted">None so far</span> : Object.entries(ev.dietary ?? {}).map(([k, n]) => <span key={k} className="chip">{k} {n}</span>)}
          </div>
        </section>
        {(waiting.length > 0 || declined.length > 0) && (
          <section className="glass panel notseated">
            {waiting.length > 0 && <h3>Not seated</h3>}
            {waiting.map((g) => (
              <button key={g.guest_id} className={"who" + (g.vip ? " vipo" : "")} onClick={() => setSel(g.guest_id)}>
                <b>{g.guest_id} {g.name}{g.vip && <span className="vip">VIP</span>}</b><span>{g.status}</span>
              </button>
            ))}
            {declined.length > 0 && <h3>Declined · never emailed again</h3>}
            {declined.map((g) => (
              <button key={g.guest_id} className="who mu" onClick={() => setSel(g.guest_id)}><b>{g.guest_id} {g.name}</b><span>{g.status}</span></button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Attention sidebar (every tab)
/** First quoted line of an alert's detail, e.g. the guest's own words. */
function quoteOf(detail: string): string | null {
  const m = detail.match(/"([^"\n]{1,140})"/);
  return m ? m[1] : null;
}

function AttentionBar({ alerts, events, onChange, onOpen }: { alerts: Alert[]; events: EventView[]; onChange: () => void; onOpen: (eventId: string, guestId: string | null) => void }) {
  const [msg, setMsg] = useState<Record<number, string>>({});
  const evById = new Map(events.map((e) => [e.event.event_id, e]));
  const vipKeys = new Set(events.flatMap((e) => e.guests.filter((g) => g.vip).map((g) => `${e.event.event_id}|${g.guest_id}`)));
  const isVip = (a: Alert) => a.type === "escalation" || a.type === "vip_over_capacity" || a.type === "vip_silence" || (!!a.guest_id && vipKeys.has(`${a.event_id}|${a.guest_id}`));
  const byPriority = (a: Alert, b: Alert) => Number(isVip(b)) - Number(isVip(a)) || b.created_at - a.created_at;
  const decisions = alerts.filter((a) => evById.has(a.event_id) && a.needs_decision && (a.status === "pending" || a.status === "held")).sort(byPriority);
  const notes = alerts.filter((a) => evById.has(a.event_id) && !a.needs_decision).sort(byPriority).slice(0, 6);
  async function decide(a: Alert, d: string) { const m = await decideAlert(a.id, d); setMsg((x) => ({ ...x, [a.id]: m })); onChange(); }

  return (
    <aside className="attention glass" aria-label="Needs your attention">
      <h2><Bell size={17} strokeWidth={1.75} aria-hidden /> Needs your attention {decisions.length > 0 && <span className="badge">{decisions.length}</span>}</h2>
      {decisions.length === 0 && <p className="muted calm">Nothing needs a decision right now. New VIP escalations, late replies and large parties appear here.</p>}
      {decisions.map((a) => {
        const q = quoteOf(a.detail);
        return (
          <article key={a.id} className={"att-item" + (isVip(a) ? " vipitem" : "")}>
            <div className="att-meta">
              {isVip(a) && <span className="vip">VIP</span>}
              <span className={"pill " + (a.status === "held" ? "warn" : "bad")}>{a.status === "held" ? "Held" : "Decide"}</span>
              <span>{a.event_id}</span><span>{clock(a.created_at)}</span>
            </div>
            <strong>{a.title}</strong>
            {q && <p className="quote">“{q}”</p>}
            <div className="row">
              <button className="btn sm" onClick={() => decide(a, "accept")}>Accept</button>
              <button className="btn ghost sm" onClick={() => decide(a, "hold")}>Hold</button>
              <button className="btn ghost danger sm" onClick={() => decide(a, "decline")}>Decline</button>
              {a.guest_id && <button className="linkbtn push" onClick={() => onOpen(a.event_id, a.guest_id)}>Open</button>}
            </div>
            {msg[a.id] && <p className="muted small">{msg[a.id]}</p>}
          </article>
        );
      })}
      {notes.length > 0 && (
        <>
          <h3>For your notes</h3>
          {notes.map((a) => (
            <button key={a.id} className="att-note" onClick={() => onOpen(a.event_id, a.guest_id)}>
              <span className="att-meta">{isVip(a) && <span className="vip">VIP</span>}<span>{a.event_id}</span><span>{clock(a.created_at)}</span></span>
              <span className="t">{a.title}</span>
            </button>
          ))}
        </>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- Errors
function ErrorsTab({ uploads, messages }: { uploads: State["uploads"]; messages: Msg[] }) {
  const bad = (uploads as unknown as { id: number; created_at: number; filename: string; event_id: string | null; ok: boolean; errors: string[]; warnings: string[]; host_notified: boolean }[]).filter((u) => !u.ok);
  const rejected = messages.filter((m) => m.kind === "file_rejected");
  if (!bad.length) return <div className="glass panel empty">No rejected files so far.</div>;
  return (
    <div className="stack">
      {bad.map((u) => (
        <section className="glass panel" key={u.id}>
          <div className="alhead">
            <b>{u.filename || "file"} {u.event_id && <span className="muted">({u.event_id})</span>}</b>
            <span className="muted">{fmt(u.created_at)}</span>
          </div>
          <div className="errbox"><ul>{u.errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div>
          {u.warnings.length > 0 && <div className="warnbox"><ul>{u.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
          <p className="muted">
            {u.host_notified ? `Host emailed (${rejected.length} “File rejected” email(s) in total; see below).` : "No valid host email in the file, so the host was not emailed."} Nothing was sent to guests.
          </p>
        </section>
      ))}
      {rejected.length > 0 && <section className="glass panel"><h3>“File rejected” emails sent to hosts</h3>{rejected.map((m) => <MsgView key={m.id} m={m} />)}</section>}
    </div>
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
