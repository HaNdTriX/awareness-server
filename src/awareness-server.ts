import * as decoding from "lib0/decoding";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness.js";
import * as Y from "yjs";
import { SnapshotStore } from "./persistence/snapshot-store.js";

const SYSTEM_ORIGIN = "server";

export type RealtimeConnection = {
  sendAwarenessUpdate: (awarenessUpdate: Uint8Array) => void;
};

type RoomContext = {
  doc: Y.Doc;
  awareness: Awareness;
  connections: Set<RealtimeConnection>;
  controlledClientsByConnection: Map<RealtimeConnection, Set<number>>;
};

type AwarenessUpdateChange = {
  added: number[];
  updated: number[];
  removed: number[];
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

  public connect(roomId: string, connection: RealtimeConnection): void {
    const room = this.getOrCreateRoom(roomId);
    room.connections.add(connection);
    room.controlledClientsByConnection.set(connection, new Set<number>());

    this.sendCurrentRoomState(room, connection);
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
      connections: new Set<RealtimeConnection>(),
      controlledClientsByConnection: new Map<RealtimeConnection, Set<number>>(),
    };

    awareness.on(
      "update",
      ({ added, updated, removed }: AwarenessUpdateChange, origin: unknown) => {
        const changedClients = [...added, ...updated, ...removed];
        if (changedClients.length === 0) {
          return;
        }

        const update = encodeAwarenessUpdate(awareness, changedClients);

        for (const connection of room.connections) {
          if (connection !== origin) {
            connection.sendAwarenessUpdate(update);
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
    connection: RealtimeConnection,
  ): void {
    const currentClientIds = Array.from(room.awareness.getStates().keys());
    if (currentClientIds.length === 0) {
      return;
    }

    const update = encodeAwarenessUpdate(room.awareness, currentClientIds);
    connection.sendAwarenessUpdate(update);
  }

  public handleIncomingAwarenessUpdate(
    roomId: string,
    connection: RealtimeConnection,
    awarenessUpdate: Uint8Array,
  ): void {
    const room = this.rooms.get(roomId);
    if (!room) {
      return;
    }
    const controlledClientIds = decodeAwarenessClientIds(awarenessUpdate);
    room.controlledClientsByConnection.set(
      connection,
      new Set<number>(controlledClientIds),
    );

    applyAwarenessUpdate(room.awareness, awarenessUpdate, connection);
  }

  public async disconnect(
    roomId: string,
    connection: RealtimeConnection,
  ): Promise<void> {
    const room = this.rooms.get(roomId);
    if (!room) {
      return;
    }

    const controlledClientIds =
      room.controlledClientsByConnection.get(connection);
    if (controlledClientIds && controlledClientIds.size > 0) {
      removeAwarenessStates(
        room.awareness,
        Array.from(controlledClientIds),
        connection,
      );
    }

    room.connections.delete(connection);
    room.controlledClientsByConnection.delete(connection);

    if (room.connections.size === 0) {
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
