// Local stand-in for Google's token endpoint and the Gmail API, used by the Playwright "gmail" project.
// It wraps the same FakeGmail the unit tests use. Test-only control routes:
//   POST /__reply {guestEmail, text, from?, ageMs?, headers?}  a guest answers their latest email
//   POST /__fail {gets}                                        fail the next N message reads (503)
//   GET  /__sent                                               what the app sent
//   POST /__reset                                              empty mailbox
import http from "node:http";
import { FakeGmail, ME } from "../tests/support/fakeGmail";

const port = Number(process.env.FAKE_GMAIL_PORT || 3318);
let gmail = new FakeGmail();

const send = (res: http.ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (url.pathname === "/health") return send(res, 200, { ok: true });
      if (url.pathname === "/__reset") {
        gmail = new FakeGmail();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/__sent") return send(res, 200, gmail.sent.map((s) => ({ to: s.to, subject: s.subject, text: s.text })));
      if (url.pathname === "/__fail") {
        gmail.failGets = Number(JSON.parse(raw || "{}").gets ?? 0);
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/__reply") {
        const b = JSON.parse(raw || "{}") as { guestEmail: string; text: string; from?: string; ageMs?: number; headers?: Record<string, string> };
        const mine = gmail.messages.filter((m) => m.labels.includes("SENT") && m.text.includes(`Intended recipient: ${b.guestEmail}`));
        const last = mine.at(-1);
        if (!last) return send(res, 404, { error: `nothing was sent for ${b.guestEmail}` });
        const id = gmail.reply({ to: last, from: b.from ?? ME, text: b.text, extraHeaders: b.headers, at: Date.now() - (b.ageMs ?? 0) });
        return send(res, 200, { id });
      }
      // Everything else is the token endpoint or the Gmail API itself.
      const target = url.pathname === "/token" ? "http://fake-google.local/token" : "http://fake-gmail.local" + url.pathname + url.search;
      const r = await gmail.handler(target, { method: req.method, headers: req.headers as Record<string, string>, body: raw || undefined });
      if (!r) return send(res, 404, { error: "no route" });
      res.writeHead(r.status, { "Content-Type": "application/json" }).end(await r.text());
    });
  })
  .listen(port, "127.0.0.1", () => console.log(`fake Gmail on http://127.0.0.1:${port}`));
