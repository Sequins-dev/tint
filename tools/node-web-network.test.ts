import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";

const web = `
import { createServer } from "node:http";
import { once } from "node:events";
export async function run() {
  const values = new Headers([["X-A", " first "], ["x-a", "second"]]);
  values.append("set-cookie", "a=1");
  values.append("Set-Cookie", "b=2");
  if (values.get("x-a") !== "first, second" || values.getSetCookie().length !== 2) return 1;
  const server = createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(303, { location: "/answer" });
      res.end();
    } else if (req.url === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("id: 7\\r\\ndata: first\\r\\ndata: second\\r\\n\\r\\n");
    } else {
      res.end(req.method + " " + req.headers["x-a"]);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  let stage = "request";
  let events;
  try {
    const request = new Request(base + "/redirect", { method: "POST", headers: values, body: "payload" });
    stage = "fetch";
    const forwarded = new Request(request);
    if (!request.bodyUsed || forwarded.bodyUsed || forwarded.body === request.body) return 8;
    const reply = await fetch(forwarded);
    if (!reply.ok || !reply.redirected || !reply.url.endsWith("/answer")) return 2;
    stage = "clone";
    const clone = reply.clone();
    if (await clone.text() !== "GET first, second" || await reply.text() !== "GET first, second" || !reply.bodyUsed) return 3;
    stage = "response";
    const synthetic = Response.json({ answer: 42 });
    if ((await synthetic.json()).answer !== 42) return 4;
    const reason = new Error("cancel");
    try { await fetch(base, { signal: AbortSignal.abort(reason) }); return 5; }
    catch (error) { if (error !== reason) return 6; }
    stage = "eventsource";
    events = new EventSource(base + "/events");
    const message = await new Promise(resolve => { events.onmessage = resolve; });
    events.close();
    if (message.data !== "first\\nsecond" || message.lastEventId !== "7" || events.readyState !== EventSource.CLOSED) return 7;
    return 42;
  } catch (error) {
    console.error(stage, error instanceof Error ? error.message : String(error));
    return 90;
  } finally {
    events?.close();
    const stopped = once(server, "close");
    server.close();
    server.closeAllConnections();
    await stopped;
  }
}
`;

registerNodeLoopbackFixture(
  "fetch and EventSource",
  "m4p4-http",
  web,
  ["http", "events"],
  ["--experimental-eventsource"],
);
