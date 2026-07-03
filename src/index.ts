import http from "node:http";
import path from "node:path";
import cors from "cors";
import express from "express";
import { WebSocketServer } from "ws";
import { AwarenessServer } from "./awareness-server.js";
import { config, isOriginAllowed } from "./config.js";
import { SnapshotStore } from "./persistence/snapshot-store.js";

const snapshotStore = new SnapshotStore();
const awarenessServer = new AwarenessServer(snapshotStore);
const app = express();

app.use(
  cors({
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error(`CORS blocked for origin: ${origin ?? "<none>"}`));
    },
    credentials: true,
  }),
);

app.use(express.static(path.resolve(process.cwd(), "public")));

app.get("/health", (_request, response) => {
  response.json({ status: "ok" });
});

const server = http.createServer(app);
const websocketServer = new WebSocketServer({ noServer: true });

await awarenessServer.restoreSnapshots();

server.on("upgrade", (request, socket, head) => {
  const origin = request.headers.origin;
  if (origin && !isOriginAllowed(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }

  const upgradeHeader = request.headers.upgrade?.toLowerCase();
  const connectionHeader = request.headers.connection?.toLowerCase() ?? "";

  if (upgradeHeader !== "websocket" || !connectionHeader.includes("upgrade")) {
    socket.destroy();
    return;
  }

  const url = new URL(
    request.url ?? "/",
    `http://${request.headers.host ?? "localhost"}`,
  );
  const roomId = url.searchParams.get("room")?.trim() || "default-room";

  websocketServer.handleUpgrade(request, socket, head, (websocket) => {
    awarenessServer.connect(roomId, websocket);
  });
});

server.listen(config.port, () => {
  console.log(`awareness server listening on port ${String(config.port)}`);
});
