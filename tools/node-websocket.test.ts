import { registerNodeLoopbackFixture } from "./node-loopback-fixture.ts";

const websocket = `
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { Buffer } from "node:buffer";
export async function run(): Promise<number> {
  const server = createServer();
  server.on("upgrade", (req, socket) => {
    const key = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + key + "\\r\\n\\r\\n");
    socket.write(Buffer.from([0x81, 2, 104, 105]));
    socket.on("data", bytes => {
      if ((bytes[0] & 15) === 8) socket.end(Buffer.from([0x88, 2, 3, 232]));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = "ws://127.0.0.1:" + server.address().port;
  const socket = new globalThis.WebSocket(endpoint);
  let greeting: string = "";
  socket.onmessage = event => {
    greeting = String(event.data);
    socket.close(1000);
  };
  const closed: CloseEvent = await new Promise(resolve => { socket.onclose = resolve; });
  const stopped = once(server, "close");
  server.close();
  await stopped;
  return greeting === "hi" && closed.code === 1000 && closed.wasClean ? 42 : 1;
}
`;

registerNodeLoopbackFixture("WebSocket", "m4p4-http-ws", websocket, [
  "http",
  "events",
  "crypto",
  "buffer",
]);
