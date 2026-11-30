"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { buildState } from "@/lib/state";

type State = Awaited<ReturnType<typeof buildState>>;
type EventView = State["events"][number];
type Msg = State["messages"][number];
type Alert = State["alerts"][number];

const TABS = ["Upload", "Events", "Guests", "Mail threads", "Host alerts", "Headcount", "Errors"] as const;
type Tab = (typeof TABS)[number];

const SAMPLES = [
  ["sample_valid_dinner.xlsx", "Valid: 12 guests, 2 VIPs, capacity 14"],
  ["sample_waitlist_demo.xlsx", "Small venue (capacity 6): shows waitlisting"],
  ["sample_vips_over_capacity.xlsx", "VIPs alone exceed capacity"],
  ["sample_party_over_4.xlsx", "Includes guests likely to bring over 4 plus-ones"],
  ["bad_capacity.xlsx", "Invalid: venue_capacity is text"],
  ["bad_missing_sheet.xlsx", "Invalid: Event sheet missing"],
  ["bad_empty_guests.xlsx", "Invalid: Guests sheet has no rows"],
  ["bad_duplicate_emails.xlsx", "Invalid: duplicate emails and ids"],
  ["bad_many_errors.xlsx", "Invalid: many problems at once"],
] as const;

const fmt = (ms: number | null | undefined) =>
  ms ? new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true }) : "—";

function leftText(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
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
    // The page also drives the agent while it is open (an external pinger does it when it is not).
    const poke = () => fetch("/api/tick", { method: "POST" }).catch(() => {});
    poke();
    const c = setInterval(poke, 15000);
    return () => { clearInterval(a); clearInterval(b); clearInterval(c); };
  }, [refresh]);

  const events = state?.events ?? [];
  useEffect(() => {
    if (events.length && !events.find((e) => e.event.event_id === eventId)) setEventId(events[0].event.event_id);
    if (!events.length && eventId) setEventId("");
  }, [events, eventId]);
  const cur = events.find((e) => e.event.event_id === eventId) ?? null;
  const pendingAlerts = (state?.alerts ?? []).filter((a) => a.needs_decision && (a.status === "pending" || a.status === "held")).length;
  const now = Date.now() + skew;

  return (
    <>
      <header className="top">
        <h1>Basil <span>&amp;</span> Brass · RSVP Agent</h1>
        <p>Upload a guest list; the agent emails guests, chases replies, reads answers with Gemini, seats people, and sends the host a final headcount. Emails are mocked to one inbox; the Mail threads tab shows who got what.</p>
      </header>
      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
            {t}
            {t === "Host alerts" && pendingAlerts > 0 && <span className="badge">{pendingAlerts}</span>}
          </button>
        ))}
      </nav>
      <main>
        {loadErr && <div className="errbox">Could not load data: {loadErr}</div>}
        {tab !== "Upload" && tab !== "Errors" && tab !== "Events" && events.length > 0 && (
          <div className="row" style={{ marginBottom: 12 }}>
            <label className="muted">Event</label>
            <select value={eventId} onChange={(e) => setEventId(e.target.value)}>
              {events.map((e) => (
                <option key={e.event.event_id} value={e.event.event_id}>
                  {e.event.event_id} · {e.event.event_name}
                </option>
              ))}
            </select>
          </div>
        )}
        {tab === "Upload" && <UploadTab onDone={refresh} />}
        {tab === "Events" && <EventsTab events={events} now={now} onChange={refresh} onOpen={(id) => { setEventId(id); setTab("Guests"); }} />}
        {tab === "Guests" && <GuestsTab ev={cur} />}
        {tab === "Mail threads" && <ThreadsTab ev={cur} messages={state?.messages ?? []} onChange={refresh} />}
        {tab === "Host alerts" && <AlertsTab alerts={state?.alerts ?? []} events={events} onChange={refresh} />}
        {tab === "Headcount" && <HeadcountTab ev={cur} now={now} />}
        {tab === "Errors" && <ErrorsTab uploads={state?.uploads ?? []} messages={state?.messages ?? []} />}
      </main>
    </>
  );
}

// ---------------------------------------------------------------- Upload
type UploadRes = { ok: boolean; event_id?: string; errors: string[]; warnings: string[]; hostNotified?: boolean; guestCount?: number };

function UploadTab({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<UploadRes | null>(null);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function send(file: File) {
    setBusy(true);
    setRes(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      setRes(await r.json());
    } catch (e) {
      setRes({ ok: false, errors: ["Could not reach the server: " + (e instanceof Error ? e.message : "unknown")], warnings: [] });
    } finally {
      setBusy(false);
      onDone();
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
      <div className="card">
        <h3>Upload an event file (.xlsx)</h3>
        <p className="muted">Two sheets: <b>Guests</b> (guest_id, name, email, vip) and <b>Event</b> (event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes). If anything is wrong, nothing is sent to guests.</p>
        <div
          className={"drop" + (over ? " over" : "")}
          onClick={() => input.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) send(f); }}
        >
          {busy ? "Checking and starting…" : "Drop the .xlsx here, or click to choose a file"}
          <input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) send(f); e.target.value = ""; }} />
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <span className="muted">No file handy? Run a sample:</span>
          <select defaultValue="" disabled={busy} onChange={(e) => { const v = e.target.value; e.target.value = ""; if (v) runSample(v); }}>
            <option value="">Choose a sample file…</option>
            {SAMPLES.map(([f, d]) => <option key={f} value={f}>{f.replace(".xlsx", "")} — {d}</option>)}
          </select>
        </div>
        {res && res.ok && (
          <div className="okbox">
            <b>Started {res.event_id}.</b> Invitations are going out to {res.guestCount} guests. Open the Events or Mail threads tab to follow along.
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
      </div>
      <div className="card">
        <h3>Sample files</h3>
        <p className="muted">Run a sample with one click, or download it to look inside. Use the “Delete” button on the Events tab to re-run the same event.</p>
        <div className="grid">
          {SAMPLES.map(([f, d]) => (
            <div key={f} className="row" style={{ justifyContent: "space-between" }}>
              <div><b>{f}</b><div className="muted">{d}</div></div>
              <div className="row">
                <button className="btn" disabled={busy} onClick={() => runSample(f)}>Run sample</button>
                <a className="btn ghost" href={`/samples/${f}`} download>Download</a>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Events
function EventsTab({ events, now, onChange, onOpen }: { events: EventView[]; now: number; onChange: () => void; onOpen: (id: string) => void }) {
  if (!events.length) return <div className="card muted">No events yet. Upload a file on the Upload tab.</div>;
  async function del(id: string) {
    if (!confirm(`Delete ${id} and all its guests, emails and alerts? This cannot be undone.`)) return;
    await fetch(`/api/events/${encodeURIComponent(id)}`, { method: "DELETE" });
    onChange();
  }
  return (
    <div className="grid">
      {events.map((e) => {
        const left = e.event.close_at - now;
        const pct = Math.min(100, Math.round((e.seatsUsed / e.event.capacity) * 100));
        return (
          <div className="card" key={e.event.event_id}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h3>{e.event.event_id} · {e.event.event_name}</h3>
              <span className={"pill " + (e.event.status === "running" ? "warn" : "ok")}>{e.event.status === "running" ? "RSVP OPEN" : "CLOSED"}</span>
            </div>
            <div className="muted">Host: {e.event.host_email}</div>
            <div className="muted">Gap {e.event.gap_min} min · window {e.event.window_min} min · closes {fmt(e.event.close_at)}</div>
            <p style={{ margin: "10px 0 4px" }}>
              {e.event.status === "running" ? <>Time left: <b>{leftText(left)}</b></> : <>Closed {fmt(e.event.closed_at)}</>}
            </p>
            <div className="muted">Seats {e.isFinal ? "used" : "(provisional)"}: <b>{e.seatsUsed}</b> of {e.event.capacity}</div>
            <div className="bar" style={{ margin: "4px 0 10px" }}><div style={{ width: pct + "%" }} /></div>
            <div className="muted">
              {e.counts.invited} invited · {e.counts.replied} replied · {e.counts.attending} attending · {e.counts.waitlisted} waitlisted · {e.counts.declined} declined · {e.counts.noReply} no reply
            </div>
            {e.event.warnings.length > 0 && <div className="warnbox"><ul>{e.event.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" onClick={() => onOpen(e.event.event_id)}>Open</button>
              <button className="btn ghost danger" onClick={() => del(e.event.event_id)}>Delete</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Guests
function GuestsTab({ ev }: { ev: EventView | null }) {
  if (!ev) return <div className="card muted">No event selected.</div>;
  const pillFor = (s: string) => (s.startsWith("ATTENDING") ? "ATTENDING" : s.startsWith("WAITLISTED") ? "WAITLISTED" : s.startsWith("DECLINED") ? "DECLINED" : "");
  return (
    <div className="card tblwrap">
      <table>
        <thead><tr><th>ID</th><th>Name</th><th>VIP</th><th>Status</th><th>Plus-ones</th><th>Seats</th><th>Dietary</th><th>Reminders</th><th>Last reply</th></tr></thead>
        <tbody>
          {ev.guests.map((g) => (
            <tr key={g.guest_id}>
              <td>{g.guest_id}</td>
              <td>{g.name}<div className="muted">{g.email}</div></td>
              <td>{g.vip ? <span className="pill vip">VIP</span> : ""}</td>
              <td><span className={"pill " + pillFor(g.status)}>{g.status}</span></td>
              <td>{g.answered === "yes" ? g.plus_ones : "—"}</td>
              <td>{g.seats ?? "—"}</td>
              <td>{[g.dietary_own && "own: " + g.dietary_own, g.dietary_pp && "plus-ones: " + g.dietary_pp].filter(Boolean).join(" · ") || "—"}</td>
              <td>{g.reminders_sent} of 2</td>
              <td>{fmt(g.last_reply_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------- Threads
function ThreadsTab({ ev, messages, onChange }: { ev: EventView | null; messages: Msg[]; onChange: () => void }) {
  const [gid, setGid] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const guests = ev?.guests ?? [];
  useEffect(() => {
    if (guests.length && !guests.find((g) => g.guest_id === gid)) setGid(guests[0].guest_id);
  }, [guests, gid]);
  const thread = useMemo(() => messages.filter((m) => ev && m.event_id === ev.event.event_id && m.guest_id === gid), [messages, ev, gid]);
  const hostMsgs = useMemo(() => messages.filter((m) => ev && m.event_id === ev.event.event_id && m.guest_id === null), [messages, ev]);
  const [showHost, setShowHost] = useState(false);
  if (!ev) return <div className="card muted">No event selected.</div>;
  const g = guests.find((x) => x.guest_id === gid);

  async function send() {
    if (!text.trim()) return;
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/reply", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventId: ev!.event.event_id, guestId: gid, text }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "failed");
      setText("");
    } catch (e) { setErr(e instanceof Error ? e.message : "failed"); }
    finally { setBusy(false); onChange(); }
  }

  const list = showHost ? hostMsgs : thread;
  return (
    <div className="threads">
      <div className="glist">
        <button className={showHost ? "on" : ""} onClick={() => setShowHost(true)}><b>Host inbox</b><div className="muted">{hostMsgs.length} emails to {ev.event.host_email}</div></button>
        {guests.map((x) => (
          <button key={x.guest_id} className={!showHost && x.guest_id === gid ? "on" : ""} onClick={() => { setShowHost(false); setGid(x.guest_id); }}>
            <b>{x.guest_id}</b> {x.name} {x.vip && <span className="pill vip">VIP</span>}
            <div className="muted">{x.status}</div>
          </button>
        ))}
      </div>
      <div>
        <div className="card">
          <h3>{showHost ? `Emails to the host (${ev.event.host_email})` : g ? `${g.name} · ${g.email}` : ""}</h3>
          {list.length === 0 && <div className="muted">No emails yet.</div>}
          {list.map((m) => <MsgView key={m.id} m={m} />)}
        </div>
        {!showHost && g && (
          <div className="card">
            <h3>Reply as {g.name}</h3>
            <p className="muted">Type what this guest would write back. Gemini reads it and the agent responds.</p>
            <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder='e.g. "Yes, I will come with my wife. She is vegetarian."' />
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn" disabled={busy || !text.trim()} onClick={send}>{busy ? "Reading with Gemini…" : "Send reply as guest"}</button>
              {err && <span style={{ color: "var(--red)" }}>{err}</span>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MsgView({ m }: { m: Msg }) {
  const r = m.reading as null | { status: string; plus_ones: number | null; plus_one_basis: string | null; dietary_own: string | null; dietary_plus_ones: string | null; needs_host_review: boolean; reason: string; source?: string };
  return (
    <div className={"msg " + m.direction}>
      <div className="meta">
        {m.direction === "out" ? `To ${m.to_addr}` : `From ${m.from_addr}`} · {fmt(m.created_at)} · <b>{m.kind.replace(/_/g, " ")}</b>
        {m.direction === "out" && <> · <span className={"pill " + (m.delivery === "sent" ? "ok" : m.delivery === "failed" ? "bad" : "warn")} title={m.delivery_note ?? ""}>{m.delivery}</span></>}
      </div>
      <div className="subj">{m.subject}</div>
      <div className="body">{m.body}</div>
      {r && (
        <div className="reading">
          <b>Gemini’s reading</b>{r.source === "fallback" ? " (fallback reader)" : ""}: <code>{r.status}</code>
          {" · plus-ones: "}<code>{r.plus_ones ?? "none stated"}</code>{r.plus_one_basis ? ` (${r.plus_one_basis})` : ""}
          {" · dietary: "}<code>{r.dietary_own ?? "—"}</code>{r.dietary_plus_ones ? <> / plus-ones <code>{r.dietary_plus_ones}</code></> : null}
          {" · host review: "}<code>{r.needs_host_review ? "yes" : "no"}</code>
          <div className="muted">{r.reason}</div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Alerts
function AlertsTab({ alerts, events, onChange }: { alerts: Alert[]; events: EventView[]; onChange: () => void }) {
  const [msg, setMsg] = useState<Record<number, string>>({});
  async function decide(id: number, decision: string) {
    const r = await fetch(`/api/alerts/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }) });
    const j = await r.json();
    setMsg((m) => ({ ...m, [id]: j.message }));
    onChange();
  }

  const vipKeys = new Set(events.flatMap((e) => e.guests.filter((g) => g.vip).map((g) => `${e.event.event_id}|${g.guest_id}`)));
  const isVip = (a: Alert) =>
    a.type === "escalation" || a.type === "vip_over_capacity" || a.type === "vip_silence" || (!!a.guest_id && vipKeys.has(`${a.event_id}|${a.guest_id}`));
  const isOpen = (a: Alert) => a.needs_decision && (a.status === "pending" || a.status === "held");
  const vipOpen = alerts.filter((a) => isVip(a) && isOpen(a));
  const otherOpen = alerts.filter((a) => !isVip(a) && isOpen(a));
  const rest = alerts.filter((a) => !isOpen(a)).sort((a, b) => Number(isVip(b)) - Number(isVip(a)));

  const card = (a: Alert) => (
    <div key={a.id} className={`card alert ${a.status}${isVip(a) ? " vipcard" : ""}`}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          {isVip(a) && <span className="pill vip">VIP</span>}{" "}
          <span className={"pill " + (a.status === "pending" ? "bad" : a.status === "accepted" ? "ok" : "warn")}>{a.needs_decision ? a.status.toUpperCase() : "INFO"}</span>{" "}
          <b>{a.event_id}</b> · {a.title}
        </div>
        <span className="muted">{fmt(a.created_at)}</span>
      </div>
      <pre>{a.detail}</pre>
      {a.needs_decision && a.status !== "accepted" && a.status !== "declined" && (
        <div className="row">
          <button className="btn" onClick={() => decide(a.id, "accept")}>Accept</button>
          <button className="btn ghost danger" onClick={() => decide(a.id, "decline")}>Decline</button>
          <button className="btn ghost" onClick={() => decide(a.id, "hold")}>Hold</button>
        </div>
      )}
      {msg[a.id] && <div className="muted" style={{ marginTop: 6 }}>{msg[a.id]}</div>}
    </div>
  );

  const vipGuests = events.flatMap((e) => e.guests.filter((g) => g.vip).map((g) => ({ e, g })));
  return (
    <>
      <div className="card vipwatch">
        <h3>VIP watch <span className="pill vip">{vipGuests.length} VIP{vipGuests.length === 1 ? "" : "s"}</span></h3>
        <p className="muted">VIPs are seated first and escalated to you before anyone else. Anything here needs your attention first.</p>
        {vipGuests.length === 0 ? (
          <div className="muted">No VIP guests yet. Upload an event with VIPs (vip = Yes) and they will be tracked here live.</div>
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
                    <tr key={e.event.event_id + g.guest_id} style={flag ? { background: "var(--amber-l)" } : undefined}>
                      <td>{e.event.event_id}</td>
                      <td><b>{g.guest_id}</b> {g.name}</td>
                      <td>{g.status}</td>
                      <td>{g.answered === "yes" ? g.plus_ones : "—"}</td>
                      <td>{g.reminders_sent} of 2</td>
                      <td>{fmt(g.last_reply_at)}</td>
                      <td>{flag ? <b style={{ color: "var(--red)" }}>{flag}</b> : <span className="muted">OK</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {vipOpen.length > 0 && <h3 style={{ margin: "18px 0 8px" }}>VIP: act on these first ({vipOpen.length})</h3>}
      {vipOpen.map(card)}
      {otherOpen.length > 0 && <h3 style={{ margin: "18px 0 8px" }}>Other decisions ({otherOpen.length})</h3>}
      {otherOpen.map(card)}
      {rest.length > 0 && <h3 style={{ margin: "18px 0 8px" }}>Information and resolved</h3>}
      {rest.map(card)}
      {alerts.length === 0 && <div className="card muted">No open alerts. VIP escalations, late replies, parties over 4 plus-ones and unusual replies will be listed here, VIPs first.</div>}
    </>
  );
}

// ---------------------------------------------------------------- Headcount
function HeadcountTab({ ev, now }: { ev: EventView | null; now: number }) {
  if (!ev) return <div className="card muted">No event selected.</div>;
  const lines = ev.lines.map((l) => `${l.guest_id} | ${l.status} | ${l.seats}`).join("\n");
  const ready = ev.isFinal;
  return (
    <>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <div className="muted">{ev.isFinal ? "Final headcount (including plus-ones)" : "Live tally (provisional, decided at close)"}</div>
            <div className="stat">{ev.seatsUsed} <span className="muted" style={{ fontSize: 15 }}>of {ev.event.capacity} seats</span></div>
          </div>
          <div>
            <span className={"pill " + (ready ? "ok" : "warn")}>{ev.ready}</span>
            {!ready && <div className="muted" style={{ marginTop: 4 }}>Closes in {leftText(ev.event.close_at - now)}</div>}
          </div>
        </div>
        <div className="muted" style={{ marginTop: 8 }}>The system never emails the caterer. Forward this list manually when it is ready.</div>
      </div>
      <div className="grid">
        <div className="card">
          <h3>Guest lines</h3>
          <pre className="mono">{lines}</pre>
        </div>
        <div className="card">
          <h3>Dietary requirements</h3>
          {Object.keys(ev.dietary ?? {}).length === 0 ? <div className="muted">None so far.</div> : (
            <table><tbody>{Object.entries(ev.dietary ?? {}).map(([k, n]) => <tr key={k}><td>{k}</td><td><b>{n}</b></td></tr>)}</tbody></table>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Errors
function ErrorsTab({ uploads, messages }: { uploads: State["uploads"]; messages: Msg[] }) {
  const bad = (uploads as unknown as { id: number; created_at: number; filename: string; event_id: string | null; ok: boolean; errors: string[]; warnings: string[]; host_notified: boolean }[]).filter((u) => !u.ok);
  const rejected = messages.filter((m) => m.kind === "file_rejected");
  if (!bad.length) return <div className="card muted">No rejected files so far.</div>;
  return (
    <>
      {bad.map((u) => (
        <div className="card" key={u.id}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <b>{u.filename || "file"} {u.event_id && <span className="muted">({u.event_id})</span>}</b>
            <span className="muted">{fmt(u.created_at)}</span>
          </div>
          <div className="errbox"><ul>{u.errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div>
          {u.warnings.length > 0 && <div className="warnbox"><ul>{u.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
          <div className="muted" style={{ marginTop: 8 }}>
            {u.host_notified ? `Host emailed (${rejected.length} “File rejected” email(s) in total; see the thread below).` : "No valid host email in the file, so the host was not emailed."} Nothing was sent to guests.
          </div>
        </div>
      ))}
      {rejected.length > 0 && <div className="card"><h3>“File rejected” emails sent to hosts</h3>{rejected.map((m) => <MsgView key={m.id} m={m} />)}</div>}
    </>
  );
}
