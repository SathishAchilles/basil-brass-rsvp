// Local stand-in for the Gemini API used by the Playwright run. Same script as the unit tests.
// POST /mode {"down": true} makes every call fail with 500 (a Gemini outage) until reset.
import http from "node:http";
import { respond } from "../tests/support/geminiScript";

const port = Number(process.env.FAKE_GEMINI_PORT || 3319);
let down = false;

http
  .createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200).end("ok");
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: unknown = {};
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        res.writeHead(400).end("bad json");
        return;
      }
      if (req.method === "POST" && req.url === "/mode") {
        down = !!(body as { down?: boolean }).down;
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ down }));
        return;
      }
      if (down) {
        res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "scripted outage" } }));
        return;
      }
      const { status, json } = respond(body);
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
    });
  })
  .listen(port, "127.0.0.1", () => console.log(`fake Gemini on http://127.0.0.1:${port}`));
