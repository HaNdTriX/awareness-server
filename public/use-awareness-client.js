import {
  computed,
  onBeforeUnmount,
  ref,
  watch,
} from "https://esm.sh/vue@3.5.20/dist/vue.esm-browser.js";
import * as Y from "https://esm.sh/yjs@13.6.31";
import * as awarenessProtocol from "https://esm.sh/y-protocols@1.0.7/awareness.js";
const CURSOR_STALE_AFTER_MS = 15_000;
const DEFAULT_COLORS = [
  "#dc2626",
  "#ea580c",
  "#059669",
  "#0284c7",
  "#2563eb",
  "#7c3aed",
];

const pickColor = (palette) => {
  const index = Math.floor(Math.random() * palette.length);
  return palette[index] ?? "#2563eb";
};

export const useAwarenessClient = (options = {}) => {
  const initialRoom = options.initialRoom ?? "demo-room";
  const initialName = options.initialName ?? "Guest";
  const initialUserState = options.initialUserState ?? "idle";
  const colorPalette = options.colorPalette ?? DEFAULT_COLORS;

  const room = ref(initialRoom);
  const name = ref(initialName);
  const userState = ref(initialUserState);
  const peers = ref([]);
  const remoteCursors = ref([]);
  const logs = ref([]);
  const localActiveFieldLabel = ref("none");
  const connectionStatus = ref("disconnected");

  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const localColor = pickColor(colorPalette);

  let eventSource = null;
  let connectionId = null;
  let isIntentionalDisconnect = false;
  let logId = 0;

  const isConnected = computed(() => connectionStatus.value === "connected");

  const addLog = (message) => {
    logId += 1;
    logs.value.unshift({
      id: logId,
      time: new Date().toLocaleTimeString(),
      message,
    });

    if (logs.value.length > 100) {
      logs.value.length = 100;
    }
  };

  const encodeUpdateBase64 = (clientIds) => {
    const awarenessUpdate = awarenessProtocol.encodeAwarenessUpdate(
      awareness,
      clientIds,
    );
    let binary = "";
    for (const value of awarenessUpdate) {
      binary += String.fromCharCode(value);
    }

    return btoa(binary);
  };

  const sendLocalState = async () => {
    if (!connectionId || connectionStatus.value !== "connected") {
      return;
    }

    const safeRoom = encodeURIComponent(room.value || "demo-room");
    const response = await fetch(`/awareness/update?room=${safeRoom}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      credentials: "include",
      body: JSON.stringify({
        connectionId,
        awarenessUpdateBase64: encodeUpdateBase64([doc.clientID]),
      }),
    });

    if (!response.ok && connectionStatus.value !== "disconnected") {
      addLog(`update rejected (${response.status})`);
    }
  };

  const syncDerivedState = () => {
    const nextPeers = [];
    const nextCursors = [];
    const localClientId = doc.clientID;
    const localUserId = String(localClientId);

    for (const [clientId, clientState] of awareness.getStates().entries()) {
      const fieldLabel = clientState.activeField?.label ?? "none";
      nextPeers.push({
        clientId,
        name: clientState.name ?? "anonymous",
        state: clientState.state ?? "idle",
        fieldLabel,
      });

      const isLocalClient =
        clientId === localClientId || String(clientId) === localUserId;
      const isLocalUser = clientState.userId === localUserId;

      if (isLocalClient || isLocalUser || !clientState.cursor) {
        continue;
      }

      const lastUpdatedAt =
        typeof clientState.updatedAt === "number"
          ? clientState.updatedAt
          : null;
      const isStaleCursor =
        lastUpdatedAt !== null &&
        Date.now() - lastUpdatedAt > CURSOR_STALE_AFTER_MS;

      if (isStaleCursor) {
        continue;
      }

      const suffix = clientState.activeField
        ? ` @ ${clientState.activeField.label}`
        : "";
      nextCursors.push({
        clientId,
        x: clientState.cursor.x,
        y: clientState.cursor.y,
        color: clientState.color ?? "#111",
        tag: `${clientState.name ?? "user"}${suffix}`,
      });
    }

    peers.value = nextPeers;
    remoteCursors.value = nextCursors;
    localActiveFieldLabel.value =
      awareness.getLocalState()?.activeField?.label ?? "none";
  };

  awareness.on("update", ({ added, updated, removed }, origin) => {
    syncDerivedState();

    if (origin === "local") {
      const changed = [...added, ...updated, ...removed];
      if (changed.length > 0) {
        void sendLocalState();
      }
    }
  });

  const connect = () => {
    if (eventSource) {
      return;
    }

    isIntentionalDisconnect = false;
    const safeRoom = encodeURIComponent(room.value || "demo-room");
    eventSource = new EventSource(`/events?room=${safeRoom}`, {
      withCredentials: true,
    });
    connectionStatus.value = "connecting";

    eventSource.addEventListener("ready", async (event) => {
      connectionId = event.data;

      if (connectionStatus.value === "connected") {
        await sendLocalState();
      }
    });

    eventSource.onopen = async () => {
      connectionStatus.value = "connected";
      addLog("connected");

      awareness.setLocalState({
        userId: String(doc.clientID),
        name: name.value || "Guest",
        color: localColor,
        state: userState.value,
        updatedAt: Date.now(),
      });

      await sendLocalState();
    };

    eventSource.onerror = () => {
      if (isIntentionalDisconnect) {
        return;
      }

      connectionStatus.value = "error";
      addLog("event stream error");
    };

    eventSource.addEventListener("awareness", (event) => {
      const rawUpdate = atob(event.data);
      const update = new Uint8Array(rawUpdate.length);
      for (let index = 0; index < rawUpdate.length; index += 1) {
        update[index] = rawUpdate.charCodeAt(index);
      }

      awarenessProtocol.applyAwarenessUpdate(awareness, update, "remote");
    });
  };

  const disconnect = () => {
    if (!eventSource) {
      return;
    }

    isIntentionalDisconnect = true;
    awareness.setLocalState(null);
    void sendLocalState();
    eventSource.close();
    eventSource = null;
    connectionId = null;
    connectionStatus.value = "disconnected";
    addLog("disconnected");
  };

  const setPresenceState = (nextState) => {
    userState.value = nextState;
    awareness.setLocalStateField("state", nextState);
    awareness.setLocalStateField("updatedAt", Date.now());
  };

  const focusField = (fieldId, label = fieldId) => {
    awareness.setLocalStateField("activeField", { id: fieldId, label });
    awareness.setLocalStateField("updatedAt", Date.now());
    addLog(`active field -> ${fieldId}`);
  };

  const clearFocusedField = () => {
    awareness.setLocalStateField("activeField", null);
    awareness.setLocalStateField("updatedAt", Date.now());
    addLog("active field cleared");
  };

  const updateCursorFromMouseEvent = (event) => {
    const stageElement = event.currentTarget;
    if (!(stageElement instanceof HTMLElement)) {
      return;
    }

    const rect = stageElement.getBoundingClientRect();
    awareness.setLocalStateField("cursor", {
      x: Math.round(event.clientX - rect.left),
      y: Math.round(event.clientY - rect.top),
    });
    awareness.setLocalStateField("updatedAt", Date.now());
  };

  const setDisplayName = (nextName) => {
    const normalizedName = nextName || "Guest";
    name.value = normalizedName;
    awareness.setLocalStateField("name", normalizedName);
    awareness.setLocalStateField("updatedAt", Date.now());
  };

  watch(name, (nextName) => {
    const normalizedName = nextName || "Guest";
    if (normalizedName !== name.value) {
      name.value = normalizedName;
      return;
    }

    awareness.setLocalStateField("name", normalizedName);
    awareness.setLocalStateField("updatedAt", Date.now());
  });

  const setRoom = (nextRoom) => {
    room.value = nextRoom;
  };

  syncDerivedState();

  onBeforeUnmount(() => {
    disconnect();
    awareness.destroy();
    doc.destroy();
  });

  return {
    room,
    name,
    userState,
    peers,
    remoteCursors,
    logs,
    localActiveFieldLabel,
    connectionStatus,
    isConnected,
    connect,
    disconnect,
    setPresenceState,
    focusField,
    clearFocusedField,
    updateCursorFromMouseEvent,
    setDisplayName,
    setRoom,
    addLog,
  };
};
