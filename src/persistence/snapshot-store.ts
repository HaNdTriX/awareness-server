import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { config } from "../config.js";
import type { PersistedRoom, PersistedSnapshot } from "../types.js";

const persistedRoomSchema = z.object({
  roomId: z.string(),
  savedAt: z.number(),
  awarenessUpdateBase64: z.string(),
});

const persistedSnapshotSchema = z.object({
  version: z.literal(1),
  rooms: z.array(persistedRoomSchema),
});

const EMPTY_SNAPSHOT: PersistedSnapshot = {
  version: 1,
  rooms: [],
};

const now = (): number => Date.now();

export class SnapshotStore {
  private readonly filePath: string;

  public constructor(filePath: string = config.snapshotFile) {
    this.filePath = filePath;
  }

  public async loadFreshRooms(): Promise<Map<string, Uint8Array>> {
    const snapshot = await this.readSnapshot();
    const cutoff = now() - config.snapshotTtlMs;
    const fresh = snapshot.rooms.filter((room) => room.savedAt >= cutoff);
    const restored = new Map<string, Uint8Array>();

    for (const room of fresh) {
      restored.set(
        room.roomId,
        Buffer.from(room.awarenessUpdateBase64, "base64"),
      );
    }

    if (fresh.length !== snapshot.rooms.length) {
      await this.writeSnapshot({
        version: 1,
        rooms: fresh,
      });
    }

    return restored;
  }

  public async saveRoom(
    roomId: string,
    awarenessUpdate: Uint8Array,
  ): Promise<void> {
    const snapshot = await this.readSnapshot();
    const roomRecord: PersistedRoom = {
      roomId,
      savedAt: now(),
      awarenessUpdateBase64: Buffer.from(awarenessUpdate).toString("base64"),
    };

    const nextRooms = snapshot.rooms.filter((room) => room.roomId !== roomId);
    nextRooms.push(roomRecord);

    await this.writeSnapshot({
      version: 1,
      rooms: nextRooms,
    });
  }

  public async removeRoom(roomId: string): Promise<void> {
    const snapshot = await this.readSnapshot();
    const nextRooms = snapshot.rooms.filter((room) => room.roomId !== roomId);

    if (nextRooms.length === snapshot.rooms.length) {
      return;
    }

    await this.writeSnapshot({
      version: 1,
      rooms: nextRooms,
    });
  }

  private async readSnapshot(): Promise<PersistedSnapshot> {
    try {
      const fileContents = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(fileContents) as unknown;
      const result = persistedSnapshotSchema.safeParse(parsed);
      return result.success ? result.data : EMPTY_SNAPSHOT;
    } catch {
      return EMPTY_SNAPSHOT;
    }
  }

  private async writeSnapshot(snapshot: PersistedSnapshot): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(snapshot, null, 2), "utf8");
  }
}
