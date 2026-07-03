export type UserPresenceState = "idle" | "typing" | "away";

export type CursorState = {
  x: number;
  y: number;
};

export type ActiveFieldState = {
  id: string;
  label: string;
};

export type AwarenessClientState = {
  userId: string;
  name: string;
  color: string;
  state: UserPresenceState;
  cursor?: CursorState;
  activeField?: ActiveFieldState;
  updatedAt: number;
};

export type PersistedRoom = {
  roomId: string;
  savedAt: number;
  awarenessUpdateBase64: string;
};

export type PersistedSnapshot = {
  version: 1;
  rooms: PersistedRoom[];
};
