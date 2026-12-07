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
    mode: "same-origin",
    cache: "only-if-cached",
    referrer: "about:client",
    referrerPolicy: "no-referrer",
    integrity: "",
    keepalive: false,
  });
  const mode: string = request.mode;
  const cache: string = request.cache;
  const destination: string = request.destination;
  const referrer: string = request.referrer;
  const referrerPolicy: string = request.referrerPolicy;
  const integrity: string = request.integrity;
  const keepalive: boolean = request.keepalive;
  void [
    mode,
    cache,
    destination,
    referrer,
    referrerPolicy,
    integrity,
    keepalive,
  ];
  const result: Response = await fetch(request);
  const blob: Blob = await result.clone().blob();
  const parsedForm: FormData = await result.clone().formData();
  void [blob, parsedForm];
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
