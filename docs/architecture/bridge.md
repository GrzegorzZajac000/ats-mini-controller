# Sharing a radio (remote bridge)

A host on a desktop browser shares its ATS Mini with up to ten guests who hold the link and a password. Audio (Opus, from a line input) and status frames travel browser to browser over WebRTC; if the host allows it, one guest at a time can tune.

There is deliberately no public list of hosts.

## Pieces

- `src/bridge/`: shared protocol, validators, the password exchange (CPace on `@noble`), WebRTC helpers, lease, tune queue, token bucket.
- `src/bridge/server/`: Worker only. `roomCore.js` (pure room logic, returns effects), `BridgeRoom.js` (the Durable Object that runs it), `turn.js`, `route.js`. Relative imports only, and no crypto: the server never sees the password or the session keys.
- `src/bridge/host/`, `src/features/bridge/`: the host side ("Share radio" in Radio tools).
- `src/bridge/guest/`, `src/features/remote/`, `src/app/[locale]/remote/`: the guest page, `/<locale>/remote#<roomId>`.

`worker.ts` answers `/api/bridge/room/<roomId>` before OpenNext, because a Next route handler cannot upgrade to a WebSocket.

## How a session works

1. The host starts a share: a room id and a password are made in the browser.
2. Host and guests each open a signaling WebSocket to the room's Durable Object. The object only introduces peers and relays signaling.
3. Host and guest prove knowledge of the password to each other with CPace and derive keys. A wrong password gets nothing.
4. Media and data go peer to peer. A TURN relay (Cloudflare Realtime) is the fallback when no direct path exists.
5. The room id is in the URL **fragment**, which never reaches a server. Nothing may copy it into a query, a log or analytics.

While sharing, the radio's volume is locked at a fixed level (the line-in level depends on it) and volume writes are refused centrally.

## Constraints

- **The guest page is a bare route**: static, not indexed, and it must not import ConnectionService, transports, device contexts or the controller tree (`tests/unit/remoteGuestPage.test.js`). The session code is reached through one lazy import.
- **Bridge code is never in an initial load.** Only a few small pieces are (`src/shell/bridgeStore.js`, the entry hook, the sharing chip, the volume-lock note); `tests/unit/bridge/hostPins.test.js` lists them.
- **`left {guestId}` means the guest's signaling socket closed**, not that the guest left: guests close it once their peer connection is up.
- **RoomCore is the contract.** The Durable Object and the end-to-end relay both drive the same `roomCore.js`. Every method returns effects; the wrapper performs them.
- **Deploys.** A hibernated Durable Object keeps its sockets across a deploy, an active one drops them. Every change to the object must stay compatible with pages that are already open. The Durable Object migration in `wrangler.jsonc` is append-only: never remove it or the `BridgeRoom` export.
- **A share survives navigation** (the controller is module level), a bfcache restore ends it, and leaving to the firmware installer asks first.
- An ended room is wiped except a small tombstone, so an old link stays dead.

## Testing

`e2e/specs/bridge/` runs the real `roomCore.js` behind a routed WebSocket (`e2e/support/bridgeRelay.mjs`) with a fake microphone. `harness.spec.mjs` tests the harness alone: if it passes and another bridge spec fails, look at the app. Two things cannot be tested in CI and are checked by hand before a release: background listening on a real Android phone, and audio levels on real hardware.
