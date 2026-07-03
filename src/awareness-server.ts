import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness.js";
import * as Y from "yjs";
import { SnapshotStore } from "./persistence/snapshot-store.js";

const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 3;
const SYSTEM_ORIGIN = "server";
const SOCKET_OPEN = 1;

type SocketMessage = Buffer | ArrayBuffer | Uint8Array | Buffer[] | string;

type RealtimeSocket = {
  readyState: number;
  send: (data: Uint8Array) => void;
  on: {
    (event: "message", listener: (rawData: SocketMessage) => void): void;
    (event: "close" | "error", listener: () => void): void;
  };
};

type RoomContext = {
  doc: Y.Doc;
  awareness: Awareness;
  sockets: Set<RealtimeSocket>;
  controlledClientsBySocket: Map<RealtimeSocket, Set<number>>;
};

type AwarenessUpdateChange = {
  added: number[];
  updated: number[];
  removed: number[];
};

const encodeAwarenessMessage = (awarenessUpdate: Uint8Array): Uint8Array => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(encoder, awarenessUpdate);
  return encoding.toUint8Array(encoder);
};

const encodeQueryAwarenessMessage = (): Uint8Array => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_QUERY_AWARENESS);
  return encoding.toUint8Array(encoder);
};

const decodeAwarenessClientIds = (update: Uint8Array): number[] => {
  const decoder = decoding.createDecoder(update);
  const numberOfClients = decoding.readVarUint(decoder);
  const clientIds: number[] = [];

  for (let index = 0; index < numberOfClients; index += 1) {
    const clientId = decoding.readVarUint(decoder);
    decoding.readVarUint(decoder);
    decoding.readVarString(decoder);
    clientIds.push(clientId);
  }

  return clientIds;
};

const sendIfOpen = (socket: RealtimeSocket, message: Uint8Array): void => {
  if (socket.readyState === SOCKET_OPEN) {
    socket.send(message);
  }
};

const toUint8Array = (rawData: SocketMessage): Uint8Array | null => {
  if (typeof rawData === "string") {
    return null;
  }

  if (rawData instanceof Buffer) {
    return new Uint8Array(rawData);
  }

  if (rawData instanceof ArrayBuffer) {
    return new Uint8Array(rawData);
  }

  if (Array.isArray(rawData)) {
    return new Uint8Array(Buffer.concat(rawData));
  }

  return new Uint8Array(rawData);
};

export class AwarenessServer {
  private readonly rooms = new Map<string, RoomContext>();
  private readonly snapshotStore: SnapshotStore;

  public constructor(snapshotStore: SnapshotStore) {
    this.snapshotStore = snapshotStore;
  }

  public async restoreSnapshots(): Promise<void> {
    const restored = await this.snapshotStore.loadFreshRooms();

    for (const [roomId, update] of restored) {
      const room = this.getOrCreateRoom(roomId);
      applyAwarenessUpdate(room.awareness, update, SYSTEM_ORIGIN);
    }
  }

  public connect(roomId: string, socket: RealtimeSocket): void {
    const room = this.getOrCreateRoom(roomId);
    room.sockets.add(socket);
    room.controlledClientsBySocket.set(socket, new Set<number>());

    this.sendCurrentRoomState(room, socket);

    socket.on("message", (rawData) => {
      const data = toUint8Array(rawData);
      if (!data) {
        return;
      }

      this.handleIncomingMessage(roomId, socket, data);
    });

    socket.on("close", () => {
      void this.disconnect(roomId, socket);
    });

    socket.on("error", () => {
      void this.disconnect(roomId, socket);
    });

    sendIfOpen(socket, encodeQueryAwarenessMessage());
  }

  private getOrCreateRoom(roomId: string): RoomContext {
    const existing = this.rooms.get(roomId);
    if (existing) {
      return existing;
    }

    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    const room: RoomContext = {
      doc,
      awareness,
      sockets: new Set<RealtimeSocket>(),
      controlledClientsBySocket: new Map<RealtimeSocket, Set<number>>(),
    };

    awareness.on(
      "update",
      ({ added, updated, removed }: AwarenessUpdateChange, origin: unknown) => {
        const changedClients = [...added, ...updated, ...removed];
        if (changedClients.length === 0) {
          return;
        }

        const update = encodeAwarenessUpdate(awareness, changedClients);
        const message = encodeAwarenessMessage(update);

        for (const socket of room.sockets) {
          if (socket !== origin) {
            sendIfOpen(socket, message);
          }
        }

        const allClientIds = Array.from(awareness.getStates().keys());
        if (allClientIds.length > 0) {
          const snapshotUpdate = encodeAwarenessUpdate(awareness, allClientIds);
          void this.snapshotStore.saveRoom(roomId, snapshotUpdate);
        } else {
          void this.snapshotStore.removeRoom(roomId);
        }
      },
    );

    this.rooms.set(roomId, room);
    return room;
  }

  private sendCurrentRoomState(
    room: RoomContext,
    socket: RealtimeSocket,
  ): void {
    const currentClientIds = Array.from(room.awareness.getStates().keys());
    if (currentClientIds.length === 0) {
      return;
    }

    const update = encodeAwarenessUpdate(room.awareness, currentClientIds);
    sendIfOpen(socket, encodeAwarenessMessage(update));
  }

  private handleIncomingMessage(
    roomId: string,
    socket: RealtimeSocket,
    rawMessage: Uint8Array,
  ): void {
    const room = this.rooms.get(roomId);
    if (!room) {
      return;
    }

    const decoder = decoding.createDecoder(rawMessage);
    const messageType = decoding.readVarUint(decoder);

    if (messageType === MESSAGE_QUERY_AWARENESS) {
      this.sendCurrentRoomState(room, socket);
      return;
    }

    if (messageType !== MESSAGE_AWARENESS) {
      return;
    }

    const awarenessUpdate = decoding.readVarUint8Array(decoder);
    const controlledClientIds = decodeAwarenessClientIds(awarenessUpdate);
    room.controlledClientsBySocket.set(
      socket,
      new Set<number>(controlledClientIds),
    );

    applyAwarenessUpdate(room.awareness, awarenessUpdate, socket);
  }

  private async disconnect(
    roomId: string,
    socket: RealtimeSocket,
  ): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) {
      return;
    }

    const controlledClientIds = room.controlledClientsBySocket.get(socket);
    if (controlledClientIds && controlledClientIds.size > 0) {
      removeAwarenessStates(
        room.awareness,
        Array.from(controlledClientIds),
        socket,
      );
    }

    room.sockets.delete(socket);
    room.controlledClientsBySocket.delete(socket);

    if (room.sockets.size === 0) {
      room.awareness.destroy();
      room.doc.destroy();
      this.rooms.delete(roomId);

      const currentStates = room.awareness.getStates();
      if (currentStates.size === 0) {
        await this.snapshotStore.removeRoom(roomId);
      }
    }
  }
}
