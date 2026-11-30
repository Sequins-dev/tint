import dgram from "node:dgram";
import tls from "node:tls";
import https from "node:https";

const endpoint = dgram.createSocket({ type: "udp6" });
endpoint.on("message", (bytes, peer) =>
  endpoint.send(bytes, peer.port, peer.address),
);
endpoint.bind({ port: 0, address: "::1" });
const secure = tls.connect({ port: 443, ALPNProtocols: ["http/1.1"] });
secure.once("secureConnect", () =>
  secure.getPeerCertificate().raw?.toString("hex"),
);
const agent = new https.Agent({ ca: [], keepAlive: true });
const req = https.get(new URL("https://localhost/"), { agent }, (response) =>
  response.resume(),
);
req.on("error", (error) => error.message);
https
  .createServer({}, (_request, response) => response.end())
  .on("secureConnection", (socket) => {
    const encrypted: true = socket.encrypted;
    return encrypted;
  });
// @ts-expect-error A UDP message listener receives bytes and peer information.
endpoint.on("message", (number: number) => number);
