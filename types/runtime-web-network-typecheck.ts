import http2, { type IncomingHttpHeaders, type Settings } from "node:http2";

const settings: Settings = { initialWindowSize: 65535 };
const server = http2.createServer({ settings });
server.on("stream", (stream, headers) => {
  const request: IncomingHttpHeaders = headers;
  stream.respond({ ":status": 200, "x-path": request[":path"] });
  stream.end();
});
const session = http2.connect("http://127.0.0.1:8000", { settings });
session.request({ ":path": "/test" }).on("response", (headers) => {
  const status: number | undefined = headers[":status"];
  void status;
});

async function fetchBody(): Promise<Uint8Array> {
  const form = new FormData();
  form.set("file", new File(["test"], "test.txt"));
  const request = new Request("http://127.0.0.1:8000", {
    method: "POST",
    body: form,
    headers: new Headers({ accept: "text/plain" }),
  });
  const result: Response = await fetch(request);
  return result.bytes();
}
void fetchBody;
declare const socket: WebSocket;
socket.onclose = (event) => {
  const code: number = event.code;
  void code;
};
declare const source: EventSource;
source.onmessage = (event) => {
  const data: string | null = event.data;
  void data;
};
