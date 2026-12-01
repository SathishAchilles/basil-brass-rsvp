// Records a ~90 s product demo of the whole app with Playwright: a visible cursor, typed replies
// and a caption bar. Run it against a fresh local server (in-memory database, mail stored only,
// test routes on so the clock can be fast-forwarded):
//
//   DB_DRIVER=pglite ENABLE_TEST_ROUTES=1 NEXT_DIST_DIR=.next-demo MAIL_DRIVER= TICK_INTERVAL_SECONDS=5 \
//     npx next dev -p 3340 -H 127.0.0.1
//   DEMO_URL=http://127.0.0.1:3340 npx tsx scripts/record-demo.ts
//
// Output: demo/basil-brass-demo.webm, demo/scenes.json (caption timings) and PNG stills of each scene.
// Then `npx tsx scripts/edit-demo.mts` shortens idle waits, adds the captions (the in-page caption bar
// does not survive React re-rendering), the real-Gmail frames and a voiceover, and writes the MP4.
import { chromium, type Locator, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const BASE = process.env.DEMO_URL ?? "http://127.0.0.1:3340";
const OUT = path.resolve("demo");
const W = 1440;
const H = 900;

// Cursor and caption overlay, injected into every page load.
const OVERLAY = () => {
  const style = document.createElement("style");
  style.textContent = `
    #demo-cursor{position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;transform:translate(-3px,-2px);transition:transform 60ms linear}
    #demo-cursor svg{filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
    .demo-ripple{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2.5px solid #a8812f;z-index:2147483646;pointer-events:none;animation:demo-rip .5s ease-out forwards}
    @keyframes demo-rip{from{opacity:.95;transform:scale(.4)}to{opacity:0;transform:scale(1.5)}}
    #demo-cap{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483645;pointer-events:none;max-width:980px;
      background:rgba(20,35,26,.9);color:#fff;font:600 19px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;letter-spacing:-.01em;
      padding:12px 22px;border-radius:16px;box-shadow:0 14px 40px rgba(0,0,0,.28);text-align:center;transition:opacity .25s}
    #demo-cap small{display:block;font-weight:500;font-size:14px;color:#e9dcb6;margin-top:2px}
    #demo-cap:empty{opacity:0}`;
  const mount = () => {
    if (document.getElementById("demo-cursor")) return;
    document.documentElement.appendChild(style);
    const c = document.createElement("div");
    c.id = "demo-cursor";
    c.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l15 11-6.5 1.2L16 21l-3 1.4-3.4-6.6L4 20z" fill="#14231a" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    const cap = document.createElement("div");
    cap.id = "demo-cap";
    document.documentElement.appendChild(cap);
    const w = window as unknown as { __mx?: number; __my?: number };
    if (w.__mx !== undefined) c.style.transform = `translate(${w.__mx - 3}px,${(w.__my ?? 0) - 2}px)`;
    window.addEventListener("mousemove", (e) => {
      w.__mx = e.clientX; w.__my = e.clientY;
      c.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`;
    }, true);
    window.addEventListener("mousedown", (e) => {
      const r = document.createElement("div");
      r.className = "demo-ripple"; r.style.left = e.clientX + "px"; r.style.top = e.clientY + "px";
      document.documentElement.appendChild(r); setTimeout(() => r.remove(), 600);
    }, true);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
  (window as unknown as { __mountDemo?: () => void }).__mountDemo = mount;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let mouse = { x: W / 2, y: H / 2 };

const scenes: { t: number; text: string }[] = [];
let videoStart = 0;
async function caption(page: Page, text: string, sub = "") {
  if (text) scenes.push({ t: (Date.now() - videoStart) / 1000, text });
  await page.evaluate(([t, s]) => {
    if (!document.getElementById("demo-cap")) (window as unknown as { __mountDemo?: () => void }).__mountDemo?.();
    const el = document.getElementById("demo-cap");
    if (el) el.innerHTML = t ? `${t}${s ? `<small>${s}</small>` : ""}` : "";
  }, [text, sub]);
}

async function moveTo(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const b = await target.boundingBox();
  if (!b) throw new Error("target not visible");
  const x = b.x + Math.min(b.width / 2, 60);
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y, { steps: 18 });
  mouse = { x, y };
  await sleep(250);
}
async function click(page: Page, target: Locator) {
  await moveTo(page, target);
  await target.click();
  await sleep(450);
}
async function type(page: Page, target: Locator, text: string) {
  await click(page, target);
  await target.pressSequentially(text, { delay: 28 });
  await sleep(300);
}
async function still(page: Page, name: string) {
  await page.screenshot({ path: path.join(OUT, "stills", `${name}.png`) });
}
async function api(path: string, body: unknown) {
  const r = await fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(path.join(OUT, "stills"), { recursive: true });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: OUT, size: { width: W, height: H } }, deviceScaleFactor: 1 });
  await ctx.addInitScript(OVERLAY);
  const page = await ctx.newPage();
  videoStart = Date.now();
  const t0 = videoStart;
  const mark = (s: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${s}`);

  // 1. Home -------------------------------------------------------------------------------
  await page.goto(BASE + "/");
  await page.mouse.move(mouse.x, mouse.y);
  await caption(page, "Basil & Brass RSVP agent", "One guest list in. One correct headcount out.");
  mark("home");
  await sleep(2600);

  // 2. A bad file is rejected -------------------------------------------------------------
  await click(page, page.getByRole("button", { name: "New event" }).first());
  await caption(page, "Every field is checked before anything is sent", "A broken file lists every problem, and no guest gets an email");
  await page.setInputFiles("input[type=file]", "public/samples/bad_many_errors.xlsx");
  await page.locator(".errbox").waitFor();
  await moveTo(page, page.locator(".errbox li").nth(2));
  mark("rejected");
  await still(page, "01-rejected-file");
  await sleep(2800);

  // 3. A valid file starts the event ------------------------------------------------------
  await caption(page, "A valid guest list starts the event", "Invitations go out to all 12 guests at once");
  await click(page, page.getByLabel("Sample file"));
  await page.getByLabel("Sample file").selectOption("sample_valid_dinner.xlsx");
  await click(page, page.getByRole("button", { name: "Run sample" }));
  await page.locator(".evheader h1").waitFor();
  await moveTo(page, page.getByRole("list", { name: "Progress" }));
  mark("event started");
  await still(page, "02-event-page");
  // Other guests answer, and a large event is prepared, while the viewer watches the next scenes.
  const others = Promise.all([
    api("/api/reply", { eventId: "EV-01", guestId: "G002", text: "Sorry, can't make it." }),
    api("/api/reply", { eventId: "EV-01", guestId: "G003", text: "Yes, bringing 2 friends." }),
    api("/api/reply", { eventId: "EV-01", guestId: "G006", text: "Yes! We are 7 of us, the whole family is coming." }),
    api("/api/reply", { eventId: "EV-01", guestId: "G008", text: "Yes, just me." }),
  ]);
  const hall = (async () => {
    const fd = new FormData();
    fd.append("file", new Blob([readFileSync("public/samples/sample_party_over_4.xlsx")]), "sample_party_over_4.xlsx");
    const r = await fetch(BASE + "/api/upload", { method: "POST", body: fd });
    if (!r.ok) throw new Error("hall upload " + r.status);
    await Promise.all([
      api("/api/reply", { eventId: "EV-04", guestId: "G001", text: "Yes, coming with my wife." }),
      api("/api/reply", { eventId: "EV-04", guestId: "G002", text: "Yes, bringing 2 friends." }),
      api("/api/reply", { eventId: "EV-04", guestId: "G004", text: "Yes, just me." }),
    ]);
  })();
  await sleep(2400);

  // 4. Replies in the guests' own words ---------------------------------------------------
  await click(page, page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Mail/ }));
  await caption(page, "Guests reply in their own words", "Gemini reads attendance, plus-ones and dietary needs");
  await type(page, page.getByRole("textbox"), "Yes! Coming with my wife, she's vegetarian.");
  await click(page, page.getByRole("button", { name: "Send reply as guest" }));
  await page.locator(".msg.in .reading").first().waitFor({ timeout: 30_000 });
  await moveTo(page, page.locator(".msg.in .reading").first());
  mark("reply read");
  await still(page, "03-reply-read");
  await sleep(2600);

  await caption(page, "Unclear replies get exactly one clarification", "Decliners and “stop emailing me” are never emailed again");
  await click(page, page.locator('nav[aria-label="Threads"] button').filter({ hasText: /^\s*G007/ }));
  await type(page, page.getByRole("textbox"), "Maybe, depends on work.");
  await click(page, page.getByRole("button", { name: "Send reply as guest" }));
  await page.locator(".msg .meta").filter({ hasText: "clarification" }).first().waitFor({ timeout: 30_000 });
  await moveTo(page, page.locator(".msg").filter({ has: page.locator(".meta", { hasText: "clarification" }) }).first());
  mark("clarification");
  await sleep(2600);
  await others;

  // 5. Seat map ---------------------------------------------------------------------------
  await click(page, page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Seating/ }));
  await caption(page, "The seat map fills as replies arrive", "VIPs at the head, then reply order. Capacity is never exceeded.");
  await page.locator('svg.map [data-guest="G003"]').first().waitFor();
  await moveTo(page, page.locator('svg.map [data-seat="1"]'));
  await sleep(1200);
  await click(page, page.getByRole("button", { name: /^G001 Aarav Mehta, seat/ }).first());
  mark("seat thread");
  await still(page, "04-seat-map-thread");
  await sleep(2200);
  await page.keyboard.press("Escape");
  await sleep(500);

  // 6. Host decision ----------------------------------------------------------------------
  await caption(page, "Big parties wait for the host", "Over 4 plus-ones: Accept, Hold or Decline, right beside the map");
  const decision = page.locator(".attention .att-item").first();
  await decision.waitFor({ timeout: 30_000 });
  await moveTo(page, decision);
  await sleep(1600);
  await click(page, decision.getByRole("button", { name: "Accept" }));
  mark("accepted");
  await sleep(2200);
  await still(page, "05-decision-accepted");

  // 7. Reminders from the backend ---------------------------------------------------------
  await caption(page, "Reminders run on the backend, not in the browser", "At most two, one gap apart. Time is fast-forwarded for this demo.");
  await api("/api/test/advance", { eventId: "EV-01", minutes: 2.2 });
  await api("/api/test/advance", { eventId: "EV-01", minutes: 2.2 });
  await page.reload();
  await page.locator(".evheader h1").waitFor();
  await moveTo(page, page.getByRole("list", { name: "Progress" }).getByRole("listitem").filter({ hasText: "Reminder 2" }));
  await sleep(1800);
  await moveTo(page, page.locator(".sched"));
  mark("reminders");
  await still(page, "06-reminders");
  await sleep(2300);

  // 8. Close and Final headcount ----------------------------------------------------------
  await caption(page, "At the close: one Final headcount for the host", "Exact guest lines, total and dietary counts. The caterer is never emailed.");
  await api("/api/test/advance", { eventId: "EV-01", minutes: 7 });
  await page.reload();
  await page.locator(".evheader h1").waitFor();
  await click(page, page.getByRole("navigation", { name: "Event sections" }).getByRole("link", { name: /^Final headcount/ }));
  await page.locator(".finalview pre").waitFor();
  await moveTo(page, page.locator(".finalview pre"));
  mark("final headcount");
  await still(page, "07-final-headcount");
  await sleep(3200);

  // 9. Escalation, Needs attention, Uploads -----------------------------------------------
  await click(page, page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Needs attention/ }));
  await caption(page, "A silent VIP is escalated to the host", "Needs attention gathers every open decision, VIPs first");
  await moveTo(page, page.locator(".att-item").filter({ hasText: "ESCALATION" }).first());
  mark("escalation");
  await still(page, "08-escalation");
  await sleep(2600);
  await click(page, page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Uploads/ }));
  await caption(page, "Uploads keeps every file and what happened to it");
  await sleep(2000);

  // 10. A large event as an open hall ------------------------------------------------------
  await hall;
  await click(page, page.getByRole("navigation", { name: "Your events" }).getByRole("link", { name: /Wedding Welcome Dinner/ }));
  await caption(page, "Larger events become an open hall", "30 seats, rows filled from the front, VIPs first");
  await page.locator(".evheader h1").waitFor();
  await page.locator('svg.map [data-guest="G001"]').first().waitFor({ timeout: 15_000 });
  await moveTo(page, page.locator("svg.map"));
  mark("open hall");
  await still(page, "09-open-hall");
  await sleep(3000);
  await click(page, page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /^Events/ }));
  await caption(page, "Basil & Brass", "Upload, chase, read, seat, escalate, and one Final headcount");
  await sleep(3500);
  mark("end");

  await page.close();
  await ctx.close();
  await browser.close();
  const vid = readdirSync(OUT).find((f) => f.endsWith(".webm"));
  if (vid) renameSync(path.join(OUT, vid), path.join(OUT, "basil-brass-demo.webm"));
  writeFileSync(path.join(OUT, "scenes.json"), JSON.stringify({ length: (Date.now() - videoStart) / 1000, scenes }, null, 2));
  console.log("video:", path.join(OUT, "basil-brass-demo.webm"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
