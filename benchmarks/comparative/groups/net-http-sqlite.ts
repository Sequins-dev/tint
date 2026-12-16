import { Buffer } from "node:buffer";
import {
  createServer as createHttpServer,
  request as httpRequest,
} from "node:http";
import { createConnection, createServer as createNetServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { hashMix, runBenchmarkGroup } from "../harness.ts";

const tcpChunk = Buffer.alloc(16384, 0x61);

runBenchmarkGroup("net-http-sqlite", "default", [
  {
    name: "net-tcp-loopback-2mb",
    operations: 128,
    warmup: 1,
    samples: 5,
    run: async () => {
      let received = 0;
      const server = createNetServer((socket) => {
        socket.on("data", (chunk: Buffer) => {
          received += chunk.length;
        });
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      await new Promise<void>((resolve, reject) => {
        const client = createConnection({ host: "127.0.0.1", port }, () => {
          let i = 0;
          const pump = () => {
            while (i < 128) {
              i++;
              if (!client.write(tcpChunk)) {
                client.once("drain", pump);
                return;
              }
            }
            client.end();
          };
          pump();
        });
        client.on("error", reject);
        client.on("close", () => resolve());
      });
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return received;
    },
  },
  {
    name: "http-loopback-json-100-reqs",
    operations: 100,
    warmup: 1,
    samples: 5,
    run: async () => {
      const responseBody = JSON.stringify({
        ok: true,
        engine: "comparative",
        n: 42,
      });
      const server = createHttpServer((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(responseBody);
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const addr = server.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;

      let h = 0x811c9dc5;
      for (let i = 0; i < 100; i++) {
        const body = await new Promise<string>((resolve, reject) => {
          const req = httpRequest(
            { host: "127.0.0.1", port, path: `/item/${i}`, method: "GET" },
            (res) => {
              let data = "";
              res.setEncoding("utf8");
              res.on("data", (c: string) => {
                data += c;
              });
              res.on("end", () => resolve(data));
            },
          );
          req.on("error", reject);
          req.end();
        });
        h = hashMix(h, body.length);
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return h >>> 0;
    },
  },
  {
    name: "sqlite-insert-select-aggregate-2k",
    operations: 2_000,
    warmup: 1,
    samples: 5,
    run: () => {
      const db = new DatabaseSync(":memory:");
      db.exec(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, category TEXT NOT NULL, score INTEGER NOT NULL)",
      );
      db.exec("CREATE INDEX idx_items_category ON items(category)");
      const insert = db.prepare(
        "INSERT INTO items (id, category, score) VALUES (?, ?, ?)",
      );
      db.exec("BEGIN");
      for (let i = 1; i <= 2_000; i++) {
        insert.run(i, `cat-${i & 15}`, (i * 37) % 1000);
      }
      db.exec("COMMIT");
      const select = db.prepare(
        "SELECT id, score FROM items WHERE category = ? ORDER BY score DESC LIMIT 10",
      );
      let h = 0x811c9dc5;
      for (let i = 0; i < 200; i++) {
        const rows = select.all(`cat-${i & 15}`) as {
          id: number;
          score: number;
        }[];
        for (let j = 0; j < rows.length; j++) {
          h = hashMix(h, rows[j]!.id + rows[j]!.score);
        }
      }
      const agg = db
        .prepare("SELECT COUNT(*) AS cnt, SUM(score) AS total FROM items")
        .get() as { cnt: number; total: number };
      db.close();
      return hashMix(hashMix(h, agg.cnt), agg.total);
    },
  },
]);
