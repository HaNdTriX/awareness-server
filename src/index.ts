import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import {
  AwarenessServer,
  type RealtimeConnection,
} from "./awareness-server.js";
import { config, isOriginAllowed } from "./config.js";
import { SnapshotStore } from "./persistence/snapshot-store.js";

type AwarenessUpdateRequestBody = {
  connectionId?: unknown;
  awarenessUpdateBase64?: unknown;
};

const parseSingleQueryParam = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }

  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }

  return "";
};

const parseBodyString = (value: unknown): string => {
  return typeof value === "string" ? value : "";
};

const snapshotStore = new SnapshotStore();
const awarenessServer = new AwarenessServer(snapshotStore);
const app = express();
const connectionRegistry = new Map<string, Map<string, RealtimeConnection>>();

app.use(express.json({ limit: "1mb" }));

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

app.get("/events", (request, response) => {
  const origin = request.headers.origin;
  if (!isOriginAllowed(origin)) {
    response.status(403).json({ error: "origin_not_allowed" });
    return;
  }

  const roomId =
    parseSingleQueryParam(request.query.room).trim() || "default-room";
  const connectionId =
    parseSingleQueryParam(request.query.connectionId).trim() || randomUUID();

  response.setHeader("Content-Type", "text/event-stream");
  response.setHeader("Cache-Control", "no-cache, no-transform");
  response.setHeader("Connection", "keep-alive");
  response.setHeader("X-Accel-Buffering", "no");
  response.flushHeaders();

  response.write(`event: ready\ndata: ${connectionId}\n\n`);
  response.write("retry: 1500\n\n");

  const connection: RealtimeConnection = {
    sendAwarenessUpdate: (awarenessUpdate) => {
      const awarenessUpdateBase64 =
        Buffer.from(awarenessUpdate).toString("base64");
      response.write(`event: awareness\ndata: ${awarenessUpdateBase64}\n\n`);
    },
  };

  let roomConnections = connectionRegistry.get(roomId);
  if (!roomConnections) {
    roomConnections = new Map<string, RealtimeConnection>();
    connectionRegistry.set(roomId, roomConnections);
  }
  roomConnections.set(connectionId, connection);

  awarenessServer.connect(roomId, connection);

  const keepAlive = setInterval(() => {
    response.write(": ping\n\n");
  }, 25_000);

  request.on("close", () => {
    clearInterval(keepAlive);

    const trackedRoomConnections = connectionRegistry.get(roomId);
    trackedRoomConnections?.delete(connectionId);
    if (trackedRoomConnections && trackedRoomConnections.size === 0) {
      connectionRegistry.delete(roomId);
    }

    void awarenessServer.disconnect(roomId, connection);
  });
});

app.post("/awareness/update", (request, response) => {
  const origin = request.headers.origin;
  if (!isOriginAllowed(origin)) {
    response.status(403).json({ error: "origin_not_allowed" });
    return;
  }

  const roomId =
    parseSingleQueryParam(request.query.room).trim() || "default-room";
  const requestBody = (request.body ?? {}) as AwarenessUpdateRequestBody;
  const connectionId = parseBodyString(requestBody.connectionId).trim();
  const awarenessUpdateBase64 = parseBodyString(
    requestBody.awarenessUpdateBase64,
  ).trim();

  if (connectionId.length === 0 || awarenessUpdateBase64.length === 0) {
    response
      .status(400)
      .json({ error: "connectionId and awarenessUpdateBase64 are required" });
    return;
  }

  const roomConnections = connectionRegistry.get(roomId);
  const activeConnection = roomConnections?.get(connectionId);

  if (!activeConnection) {
    response.status(404).json({ error: "connection_not_found" });
    return;
  }

  const awarenessUpdate = Buffer.from(awarenessUpdateBase64, "base64");
  awarenessServer.handleIncomingAwarenessUpdate(
    roomId,
    activeConnection,
    new Uint8Array(awarenessUpdate),
  );

  response.status(204).send();
});

const server = http.createServer(app);

await awarenessServer.restoreSnapshots();

server.listen(config.port, () => {
  console.log(`awareness server listening on port ${String(config.port)}`);
});
