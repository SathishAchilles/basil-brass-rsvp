// Edits the raw recording from scripts/record-demo.ts into the final demo:
// shortens idle waits (frozen frames), inserts the real-Gmail frames before the closing card,
// and adds a voiceover (macOS `say`) timed to each scene. Needs ffmpeg and ffprobe.
//
//   npx tsx scripts/edit-demo.mts           -> demo/basil-brass-demo.mp4
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const DIR = "demo";
const RAW = path.join(DIR, "basil-brass-demo.webm");
const WORK = path.join(DIR, "work");
const VOICE = process.env.DEMO_VOICE || "Rishi";
const RATE = process.env.DEMO_RATE || "192";
const KEEP_FREEZE = 1.8; // seconds of each long idle stretch that stay in the video
const GMAIL_FRAMES = ["frame-1.png", "frame-2.png", "frame-3.png"].map((f) => path.join(DIR, "gmail", f));

// One line per caption scene, in order (see scenes.json). The Gmail line plays over the inbox frames.
const LINES = [
  "This is the Basil and Brass R S V P agent. One guest list in, one correct headcount out.",
  "Every field is checked first. A broken file lists every problem, and no guest is emailed.",
  "A valid list starts the event. Invitations go out to all twelve guests at once.",
  "Guests reply in their own words. Gemini reads who's coming, plus ones, and dietary needs.",
  "An unclear reply gets exactly one clarification. Anyone who declines is never emailed again.",
  "The seat map fills as replies arrive. V I Ps at the head, then reply order.",
  "Parties with more than four plus ones wait for the host to accept, hold, or decline.",
  "Reminders run on the backend, at most two, one gap apart. Here, time is fast forwarded.",
  "At the close, the host gets one final headcount, with exact lines, the total, and dietary counts.",
  "A silent V I P is escalated to the host.",
  "Every upload is kept, with what happened to it.",
  "Larger events become an open hall.",
  "Basil and Brass. One correct headcount, every time.",
];
const GMAIL_LINE = "And these are the real emails, delivered through Gmail. Every subject carries the event I D, from the invitation to the final headcount.";

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
const dur = (f: string) => Number(run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).trim());
const sh = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });

mkdirSync(WORK, { recursive: true });
const { scenes } = JSON.parse(readFileSync(path.join(DIR, "scenes.json"), "utf8")) as { scenes: { t: number; text: string }[] };
if (scenes.length !== LINES.length) throw new Error(`expected ${LINES.length} scenes, got ${scenes.length}`);
const rawLen = dur(RAW);

// 1. Voice clips.
const say = (text: string, name: string) => {
  const aiff = path.join(WORK, `${name}.aiff`);
  execFileSync("say", ["-v", VOICE, "-r", RATE, "-o", aiff, text]);
  const wav = path.join(WORK, `${name}.wav`);
  sh(["-i", aiff, "-ar", "48000", "-ac", "2", wav]);
  return { file: wav, len: dur(wav) };
};
const clips = LINES.map((l, i) => say(l, `line-${i}`));
const gmailClip = say(GMAIL_LINE, "line-gmail");

// 2. Idle stretches (frozen frames longer than the deliberate pauses).
const log = execFileSync("sh", ["-c", `ffmpeg -hide_banner -i "${RAW}" -vf freezedetect=n=0.001:d=3.4 -map 0:v -f null - 2>&1 | grep -E 'freeze_(start|end)'`]).toString();
const starts = [...log.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => Number(m[1]));
const ends = [...log.matchAll(/freeze_end: ([\d.]+)/g)].map((m) => Number(m[1]));
const freezes = starts.map((s, i) => ({ s, e: ends[i] ?? rawLen, keep: KEEP_FREEZE }));

// The closing card (last scene) is played separately, after the Gmail frames.
const endCardAt = scenes[scenes.length - 1].t;

// Edited time of an original time, given the cuts and the holds added so far.
const holds: { at: number; len: number }[] = [];
const mapT = (t: number) => {
  let cut = 0;
  for (const f of freezes) {
    if (t <= f.s + f.keep) break;
    cut += Math.min(t, f.e) - (f.s + f.keep);
  }
  const held = holds.filter((h) => h.at < t).reduce((s, h) => s + h.len, 0);
  return t - cut + held;
};
// Fit each scene's voice line (plus a breath): first keep more of its idle stretches, then hold
// the scene's last frame a little longer if it is still short.
for (let i = 0; i < scenes.length - 1; i++) {
  const need = clips[i].len + 0.5;
  const mine = freezes.filter((f) => f.s >= scenes[i].t && f.s < scenes[i + 1].t);
  while (mapT(scenes[i + 1].t) - mapT(scenes[i].t) < need) {
    const f = mine.find((x) => x.keep < x.e - x.s);
    if (!f) break;
    f.keep = Math.min(f.e - f.s, f.keep + 0.25);
  }
  const short = need - (mapT(scenes[i + 1].t) - mapT(scenes[i].t));
  if (short > 0) holds.push({ at: scenes[i + 1].t - 0.08, len: short });
}

// 3. Kept video pieces of the app part (up to the closing card): cut segments plus held frames.
type Piece = { kind: "seg"; a: number; b: number } | { kind: "hold"; at: number; len: number };
const pieces: Piece[] = [];
const addSeg = (a: number, b: number) => {
  for (const h of holds.filter((x) => x.at >= a && x.at < b)) {
    if (h.at - a > 0.05) pieces.push({ kind: "seg", a, b: h.at });
    pieces.push({ kind: "hold", at: h.at, len: h.len });
    a = h.at;
  }
  if (b - a > 0.05) pieces.push({ kind: "seg", a, b });
};
let at = 0;
for (const f of freezes) {
  if (f.s >= endCardAt) break;
  addSeg(at, Math.min(f.s + f.keep, endCardAt));
  at = Math.min(f.e, endCardAt);
}
addSeg(at, endCardAt);
const enc = ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", "30", "-an"];
const parts = pieces.map((p, i) => {
  const f = path.join(WORK, `piece-${i}.mp4`);
  if (p.kind === "seg") sh(["-ss", p.a.toFixed(3), "-to", p.b.toFixed(3), "-i", RAW, "-vf", "scale=1440:900", ...enc, f]);
  else {
    const png = path.join(WORK, `hold-${i}.png`);
    sh(["-ss", p.at.toFixed(3), "-i", RAW, "-frames:v", "1", png]);
    sh(["-loop", "1", "-t", p.len.toFixed(3), "-i", png, "-vf", "scale=1440:900,format=yuv420p", ...enc, f]);
  }
  return f;
});
const gmailLen = Math.max(10, gmailClip.len + 1.2);
const per = gmailLen / GMAIL_FRAMES.length;
const gparts = GMAIL_FRAMES.map((img, i) => {
  if (!existsSync(img)) throw new Error("missing " + img);
  const f = path.join(WORK, `gmail-${i}.mp4`);
  sh(["-loop", "1", "-t", per.toFixed(3), "-i", img, "-vf", "scale=1440:900,format=yuv420p", ...enc, f]);
  return f;
});
const endLen = Math.max(clips[clips.length - 1].len + 1, 3.5);
const endPart = path.join(WORK, "end.mp4");
sh(["-ss", endCardAt.toFixed(3), "-t", endLen.toFixed(3), "-i", RAW, "-vf", "scale=1440:900,tpad=stop_mode=clone:stop_duration=3", ...enc, "-t", endLen.toFixed(3), endPart]);

const list = path.join(WORK, "list.txt");
writeFileSync(list, [...parts, ...gparts, endPart].map((f) => `file '${path.resolve(f)}'`).join("\n"));
const silent = path.join(WORK, "video.mp4");
sh(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", silent]);
const appLen = parts.reduce((t, f) => t + dur(f), 0);

// 3b. Captions, drawn over the app footage in the same style as the Gmail frames (the in-page
// caption bar does not survive React re-rendering, so it is added here).
const CAPTIONS: [string, string][] = [
  ["Basil &amp; Brass RSVP agent", "One guest list in. One correct headcount out."],
  ["Every field is checked before anything is sent", "A broken file lists every problem, and no guest gets an email"],
  ["A valid guest list starts the event", "Invitations go out to all 12 guests at once"],
  ["Guests reply in their own words", "Gemini reads attendance, plus-ones and dietary needs"],
  ["Unclear replies get exactly one clarification", "Decliners and “stop emailing me” are never emailed again"],
  ["The seat map fills as replies arrive", "VIPs at the head, then reply order. Capacity is never exceeded."],
  ["Big parties wait for the host", "Over 4 plus-ones: Accept, Hold or Decline, right beside the map"],
  ["Reminders run on the backend, not in the browser", "At most two, one gap apart. Time is fast-forwarded for this demo."],
  ["At the close: one Final headcount for the host", "Exact guest lines, total and dietary counts. The caterer is never emailed."],
  ["A silent VIP is escalated to the host", "Needs attention gathers every open decision, VIPs first"],
  ["Uploads keeps every file and what happened to it", ""],
  ["Larger events become an open hall", "30 seats, rows filled from the front, VIPs first"],
  ["Basil &amp; Brass", "One correct headcount, every time."],
];
if (CAPTIONS.length !== scenes.length) throw new Error("captions and scenes differ");
const capPngs = await (async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const out: string[] = [];
  for (const [i, [t, s]] of CAPTIONS.entries()) {
    await p.setContent(`<html><body style="margin:0;background:transparent;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif">
      <div style="position:fixed;left:50%;bottom:22px;transform:translateX(-50%);max-width:980px;background:rgba(20,35,26,.9);color:#fff;font:600 19px/1.35 inherit;padding:12px 22px;border-radius:16px;box-shadow:0 14px 40px rgba(0,0,0,.28);text-align:center;white-space:nowrap">${t}${s ? `<small style="display:block;font-weight:500;font-size:14px;color:#e9dcb6;margin-top:2px">${s}</small>` : ""}</div></body></html>`);
    const f = path.join(WORK, `cap-${i}.png`);
    await p.screenshot({ path: f, omitBackground: true });
    out.push(f);
  }
  await b.close();
  return out;
})();
const windows = scenes.map((s, i) => {
  if (i === scenes.length - 1) return { a: appLen + gmailLen, b: appLen + gmailLen + endLen };
  const a = mapT(s.t);
  const b = i === scenes.length - 2 ? appLen : mapT(scenes[i + 1].t);
  return { a, b };
});
const captioned = path.join(WORK, "captioned.mp4");
const ovIn = capPngs.flatMap((f) => ["-i", f]);
let chain = "";
capPngs.forEach((_, i) => {
  const src = i === 0 ? "[0:v]" : `[v${i}]`;
  const w = windows[i];
  chain += `${src}[${i + 1}:v]overlay=0:0:enable='between(t,${w.a.toFixed(2)},${(w.b - 0.05).toFixed(2)})'[v${i + 1}];`;
});
sh(["-i", silent, ...ovIn, "-filter_complex", chain.replace(/;$/, ""), "-map", `[v${capPngs.length}]`, ...enc, captioned]);

// 4. Voice track: each line at its scene start in the edited video, the Gmail line over the frames.
const placed = [
  ...scenes.slice(0, -1).map((s, i) => ({ clip: clips[i], at: mapT(s.t) + 0.25 })),
  { clip: gmailClip, at: appLen + 0.4 },
  { clip: clips[clips.length - 1], at: appLen + gmailLen + 0.3 },
];
const inputs = placed.flatMap((p) => ["-i", p.clip.file]);
const filters = placed.map((p, i) => `[${i}:a]adelay=${Math.round(p.at * 1000)}|${Math.round(p.at * 1000)}[a${i}]`).join(";");
const mix = `${filters};${placed.map((_, i) => `[a${i}]`).join("")}amix=inputs=${placed.length}:normalize=0,loudnorm=I=-16:TP=-1.5[out]`;
const voice = path.join(WORK, "voice.wav");
sh([...inputs, "-filter_complex", mix, "-map", "[out]", "-ar", "48000", voice]);

const out = path.join(DIR, "basil-brass-demo.mp4");
sh(["-i", captioned, "-i", voice, "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", out]);
console.log(`raw ${rawLen.toFixed(1)}s -> app ${appLen.toFixed(1)}s + gmail ${gmailLen.toFixed(1)}s + end ${endLen.toFixed(1)}s = ${dur(out).toFixed(1)}s`);
console.log(out);
