# awareness-server

Awareness-only realtime server built on Yjs awareness protocol.

This project provides:

- A WebSocket awareness relay with room support.
- Awareness snapshot persistence with TTL-based recovery.
- Strict origin checks for both HTTP and WebSocket upgrades.
- A browser-based debug client in `public/` for local testing.

## Features

- Realtime presence synchronization
  - Relays Yjs awareness updates between connected clients.
  - Supports multiple rooms via `?room=...` query parameter.
  - Sends current room state to newly connected clients.

- Awareness protocol handling
  - Handles awareness update messages (`messageType = 1`).
  - Handles awareness query messages (`messageType = 3`).
  - Ignores unsupported message types safely.

- Room lifecycle management
  - Creates room context on first connect.
  - Tracks which awareness client IDs each socket controls.
  - Removes controlled client states on socket close/error.
  - Cleans up empty rooms and destroyed Yjs docs.

- Snapshot persistence
  - Persists room awareness state as base64 updates.
  - Restores fresh snapshots on startup.
  - Drops expired snapshots based on configurable TTL.
  - Deletes snapshots for empty rooms.

- HTTP server and static UI
  - Serves static files from `public/`.
  - Health endpoint at `/health`.
  - Includes a demo debug client with:
    - Connection status
    - Presence state (`idle`, `typing`, `away`)
    - Active-field tracking
    - Remote cursor visualization
    - Event log

- Security and validation
  - Origin allowlist for CORS and WebSocket upgrades.
  - Config parsing and defaults via Zod.

## Tech Stack

- Node.js 26+
- TypeScript
- Express 5
- ws
- Yjs + y-protocols
- Zod

## Project Structure

```text
src/
  index.ts                     # HTTP + WebSocket bootstrap
  awareness-server.ts          # Awareness room logic and message handling
  config.ts                    # Environment config + origin checks
  types.ts                     # Shared state and persistence types
  persistence/
    snapshot-store.ts          # JSON snapshot storage with TTL filtering
public/
  index.html                   # Browser debug client
  use-awareness-client.js      # Client awareness composable
data/
  awareness-snapshot.json      # Snapshot storage (default)
```

## Requirements

- Node.js `>= 26.0.0`
- pnpm `>= 11.9.0`

## Installation

```bash
pnpm install
```

## Running

The `dev` and `start` scripts use native Node env loading via:

- `--env-file=.env.development`

No dotenv package is used.

Development mode (watch):

```bash
pnpm run dev
```

Start once:

```bash
pnpm run start
```

Build:

```bash
pnpm run build
```

Quality checks:

```bash
pnpm run typecheck
pnpm run lint
```

## Configuration

For local development, create or edit `.env.development` (an example file is included as `.env.development.example`).

Environment variables:

| Variable          | Default                                                                                   | Description                                                     |
| ----------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `PORT`            | `8080`                                                                                    | HTTP server port.                                               |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://localhost:3000,http://localhost:8080,http://localhost:8081` | Comma-separated allowed origins. Use `*` to allow all origins.  |
| `SNAPSHOT_FILE`   | `./data/awareness-snapshot.json`                                                          | Snapshot JSON file path.                                        |
| `SNAPSHOT_TTL_MS` | `1800000`                                                                                 | Snapshot freshness TTL in milliseconds (30 minutes by default). |

Notes:

- Requests without an `Origin` header are allowed.
- Origin checks are enforced for both CORS and WebSocket upgrades.

## API

### HTTP

- `GET /health`
  - Response:

```json
{ "status": "ok" }
```

- Static files served from `public/` at `/`.

### WebSocket

Connect to:

```text
ws://<host>:<port>/ws?room=<room-id>
```

Behavior:

- If `room` is not set or blank, server uses `default-room`.
- On connect, server sends current awareness state for that room.
- Server broadcasts awareness updates to all peers except the origin socket.
- Server requests awareness state with an initial query message.

Protocol message types:

- `1` = awareness update
- `3` = awareness query

## Persistence Model

Snapshot file format:

```json
{
  "version": 1,
  "rooms": [
    {
      "roomId": "demo-room",
      "savedAt": 1750000000000,
      "awarenessUpdateBase64": "..."
    }
  ]
}
```

On startup:

- Server loads snapshot file.
- Restores only rooms with `savedAt >= now - SNAPSHOT_TTL_MS`.
- Rewrites snapshot file to remove expired rooms.

During runtime:

- Any room update writes latest room snapshot.
- Empty rooms are removed from snapshot storage.

## Local Debug Client

Open:

```text
http://localhost:8080
```

You can:

- Join a room.
- Set your display name.
- Toggle user presence state.
- Focus/blur test inputs to send active field data.
- Move mouse over the stage to publish cursor coordinates.
- Inspect peers and event log.

Tip: open multiple browser tabs/windows to simulate multiple users.

## Development Notes

- The server is awareness-only (no shared Yjs document content sync).
- Socket types in the server are intentionally structural to keep strict typed linting clean.
- Node is run with `NODE_OPTIONS='--env-file=.env.development --localstorage-file=.localstorage'` in scripts.

## License

MIT
