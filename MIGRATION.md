# Migration plan: Automerge Repo 3 (beta) + Subduction

Status: **Migrated on branch `repo-update`** (not merged, not deployed). See "Where things stand" below · Written: 2026-12-04

This document plans the move of MyWebstrates from `@automerge/automerge-repo` 2.x with
first-party network/storage adapters to `@automerge/automerge-repo` **3.0.0-beta.0** on the
**Subduction** backend. Items marked **[verify]** are assumptions read from the published
type declarations and READMEs that must be confirmed in the Phase 0 spike before relying on them.

---

## Where things stand (2026-12-04)

The app runs on automerge-repo 3.0.0-beta.0 + Subduction (`707b6d7` and later). Everything
below the "Where things stand" section is the original plan, with Phase 0 findings in §9.

**Tests.** `npm test` (50 unit tests) and `npm run test:functional` (16 suites, 147 tests, Chrome)
pass. Some suites need extra setup and are skipped without it:

| Suite | Needs |
|---|---|
| `bigStrate.test.js` | `test/data/2Hza8abPssx369KMRPs6ZASnJQo3.zip` (not committed) |
| `storageMigration.test.js` | a v2 build: `scripts/buildV2Dist.sh` (builds `main` into `.cache/v2-dist`) |
| `federation.test.js` | `SUBDUCTION_BIN=/path/to/subduction` (CLI **0.22.0**, see §9) |
| `crossBrowserFederation.test.js` | `SUBDUCTION_BIN` and Firefox; Safari too with `MWS_TEST_SAFARI=true` |
| all, in Firefox | `MWS_TEST_BROWSER=firefox` (headless; `FIREFOX_PATH` if not in /Applications) |
| all, in Safari | `MWS_TEST_BROWSER=safari`, Safari quit, "Allow remote automation" on; windows open on screen |

`clientsAndSignaling.test.js` also passes unchanged against the v2 build, so presence and
signaling behave the same as before.

**Decisions taken** (from the plan, see the commits for details):

- **Storage:** Option D. Every context opens the same Subduction IndexedDB database, and
  pages connect to the service worker over a MessagePort and wait for that connection before
  any lookup.
- **Service worker:** a persistent WebCrypto identity.
- **Sync rules** (`syncPolicy` in `coreRepo.createRepo`): all contexts share the documents of
  every strate on the device, and a server can ask a peer for anything it stores, so each
  context limits what a sync server may have. The service worker syncs with a server only the
  documents of strates that use it (its URL's server and federations,
  `createSyncServers().share`), and with pages what they ask for (the P2P page: everything).
  A page gives its servers only the documents it opened, and its service worker everything.
  Before 2026-12-08 the service worker announced everything to pages and pages had no rules,
  so documents of every strate on a device reached the servers of each strate opened on it
  (`serverSharing.test.js`).
- **SW lifetime:** pages send a heartbeat every 2 s, which keeps the SW alive and detects
  restarts (pages then reconnect). The SW closes page connections it has not heard from for
  30 s.
- **Local data migration:** the SW migrates the v2 IndexedDB once, before it serves pages
  (`webstrates/storageMigration.js`), and keeps the v2 database. If it migrated on this
  start, it reloads pages still running the v2 app after activating, then migrates once
  more to catch what they wrote in between.
- **Identity:** `clientId` is `repo.id` (a UUID per page). Message senders come from
  `originId`.
- **Sync servers:** started and stopped at runtime by `coreRepo.createSyncServers`.
  `removeSyncServer` now really disconnects. Loopback hosts use `ws://`, everything else
  `wss://`.
- **Writes:** each delivery of DOM mutation records is saved as **one** change (see
  Performance). `coreRepo.change` is re-entrant per document: a change made during another
  change of the same document joins it.
- **P2P:** WebRTC data channels are Subduction transports (`p2p/webrtcTransport.js`). Only
  checked to load; P2P was never reliable (see Open).

**Performance** (the large strate, Chrome, 3 runs each; `bigStrate.test.js`):

| | v2 | v3 |
|---|---|---|
| Import (`loadFromZip`) + first load | 3.0–3.2 s | 4.7 s |
| Second page load | 8.0–8.6 s | 9.0–9.6 s |
| Edit latency A→B / B→A | 53 / 103 ms | 52 / 54 ms |
| 200 DOM edits in one go, until on the other page | 75–86 ms | 53–54 ms (450 ms before batching) |
| Reload | ~2.5 s | 2.9–3.1 s |
| Upgrade from v2 + migration + first load | — | ~8 s |
| Bundles: `automerge.js` / `service-worker.js` | 4.3 / 5.2 MB | 8.0 / 8.9 MB (2.7 / 2.9 MB gzip) |

Every Automerge change is a separately signed, stored and synced commit in v3 (~2 ms each).
Batching DOM ops per mutation delivery removed that cost for the DOM. Code that makes many
`webstrate.data` or handle changes in a loop still pays it.

**Bugs found and fixed on the way**, some already present on `main`:
`syncServerAdded` never fired and only the first federation connected; the SW hung on an
unreachable sync server; renamed build chunks silently broke the SW install;
`copy({version})` always threw; strate code could not import `@automerge/automerge-repo`;
failed writes were silent (now `databaseError` / `editingError`); `CACHE_NAME` would have
made the upgrade keep serving v2 files.

**Open before this can ship:**

1. **Sync servers (§4.6).** v2 servers (e.g. `sync.webstrates.net`) cannot talk to this
   version, so federated strates stop syncing until each server runs `subduction_cli`
   (0.22.0 for `@automerge/subduction` 0.27.0, with `--service-name <public host>`
   behind TLS). Existing server-side data has to be moved, e.g. a client with the v2 data
   federates it to the new server, or a one-off export/import.
2. **automerge-repo 3 is beta.** Pin, follow the changelog, and rerun the suites (and
   `spike/`) on each new beta.
3. **Browsers.** Chrome and Firefox 161 pass every suite, including the big strate, the
   upgrade from v2 and federation (`MWS_TEST_BROWSER=firefox`, headless; every host name
   resolves to 127.0.0.1). Safari 27 passes the rest (`MWS_TEST_BROWSER=safari`, through
   safaridriver, `test/functional/safari.js`): `bigStrate`, `storageMigration` and
   `federation` skip there, as Safari cannot be kept off real sync servers, reuse a
   profile or run two sessions, and `domStress` types 200 keystrokes instead of 1000.
   Rerun 2026-12-07 with the later suites (`contentEditable` included): 227 pass in ~7 min;
   one fuzzing case hangs Safari and is skipped there (report.md Part 5).
   Federation *between* Chrome, Firefox and Safari passes (`crossBrowserFederation`:
   loading, live edits, signals, concurrent typing, offline edits).
   Not tested: Safari for the upgrade from v2; mobile browsers.
   Checked by hand (2026-12-07): a new [Stund](https://github.com/Webstrates/Stund) workspace
   (`/new?prototypeUrl=…/stund.zip`, the production build) loads and works in Chrome, and
   federated through a local `subduction_cli` server, Chrome and Firefox edit it together.
   This found the first-visit import map bug (report.md Part 5).
4. **Editing and errors** (done 2026-12-07): real `contentEditable` editing is tested
   (`contentEditable.test.js`, seeded random editing on two pages, `MWS_TEST_SEED` replays
   a run; it found and fixed four bugs, see report.md Part 5). The 27 known failures from the newer upstream suites
   are fixed, and so is attribute escaping (report.md §2.1). No `test.fails` are left.
5. **Failed DOM writes** (done 2026-12-07): the page brings its DOM back in line with the
   document (`webstrates/coreResync.js`), dropping the unsaved edit (reported as
   `editingError`). In v3 a storage failure also makes the document refuse further local
   edits; those are then dropped and reported the same way, until reload.
6. **P2P** (done 2026-12-07): strates made on either device open on the other through the
   P2P pages, and edits sync both ways (`p2p.test.js`, Chrome and Firefox). The service worker
   also opens a connection to the P2P page, and the P2P pages use two data channels, one opened
   from each side: a node only forwards lookups over connections it opened itself. The P2P page
   uses no STUN servers, so it connects devices on the same network only (as before).
7. **Ops outside a mutation delivery** (e.g. `op-throttle`) and `webstrate.data` loops are
   still one change each.

---

## 0. Pre-migration cleanup (on automerge-repo 2)

Done before touching dependencies, so the migration diff stays small and is covered by tests:

- **Functional tests** (`test/functional/`, `npm run test:functional`): the server-independent
  Webstrates suites ported to puppeteer-core against the production build, plus versioning,
  repo setup and error-event suites. These must pass unchanged after the migration.
- **`webstrates/coreRepo.js`** is the only module that imports the Automerge packages: repo
  creation, the tab <-> SW channel, sync servers, and `coreRepo.change(handle, fn, context)`,
  which every write goes through. §3.1's per-file inventory now mostly collapses into this
  module; the migration replaces its internals (cf. `spike/syncServers.js`,
  `spike/messagePortTransport.js`).
- **All `create()`/`clone()` calls are awaited**, and `coreRepo.change()` always returns a
  Promise, so §3.2 and §3.3 are already done.
- **Error surface:** `webstrate.on('databaseError' | 'editingError')` (`webstrates/databaseErrors.js`).
  The v3 write failures (§2) arrive there.
- **Service worker cache list** is in `filesToCache.js`, and the SW build fails if it does not
  match `dist/`. Adding Subduction will change the chunks, and before this a renamed chunk
  silently stopped the SW from installing.

Findings that matter for the migration:

- `'change'` fires synchronously inside `change()` in v2 **and v3**, so `coreDocument`'s
  `suppressChanges` keeps working (`spike/test/repoBasics.test.js`).
- **A failed DOM write leaves the page's DOM and the document diverged.** The next op's path
  is wrong ("index N is out of bounds"), and the page does not recover until it is reloaded
  (`test/functional/databaseErrors.test.js`, recorded as `test.fails`). With v3 a write failure also
  makes the document refuse further local edits. Recovery should re-populate the DOM from the
  document after a failed write; design it as part of Phase 3.

## 1. Target versions

| Package | Now (installed) | Target | Notes |
|---|---|---|---|
| `@automerge/automerge` | 3.2.6 | **3.5.0** (exact) | Repo 3 beta depends on exactly `3.5.0`. Our `overrides` force a single version, so we cannot use `3.6.0-alpha.0` (`next`) until a repo release depends on it. |
| `@automerge/automerge-repo` | 2.5.5 | **3.0.0-beta.0** | `next` tag. |
| `@automerge/automerge-repo-subduction` | — | **3.0.0-beta.0** | New. Depends on `@automerge/subduction@0.27.0`. |
| `@automerge/automerge-repo-subduction-storage-indexeddb` | — | **3.0.0-beta.0** | New. Replaces `automerge-repo-storage-indexeddb`. |
| `@automerge/automerge-repo-subduction-network-websocket` | — | **3.0.0-beta.0** | New. Replaces `automerge-repo-network-websocket`. |
| `@automerge/subduction` | — | **0.27.0** (match the backend's dependency, not `latest` 0.28.0) | WASM engine. |
| `@automerge/automerge-repo-storage-indexeddb` | 2.5.5 | **remove** | |
| `@automerge/automerge-repo-network-websocket` | 2.5.5 | **remove** | |
| `@automerge/automerge-repo-network-messagechannel` | 2.5.5 | **remove** | No Subduction equivalent; we write our own (see §4.3). |
| `@automerge/automerge-repo-network-broadcastchannel` | 2.5.5 | **remove** | Not imported anywhere today; drop it. |

All of these are pinned exactly (no `^`) while on beta.

---

## 2. What changes in Repo 3

The key points from the Repo 3 README, as they affect us:

- `new Repo({ network, storage, peerId, sharePolicy })` → `new Repo({ backend })`. Networking and
  storage belong to the backend.
- `repo.networkSubsystem.addNetworkAdapter()` no longer exists. Network adapters are passed to
  the backend at construction. Extra connections can be added later with
  `backend.addConnection(transport, audience)` / `backend.acceptConnection(transport, audience)`.
- `sharePolicy` → backend `syncPolicy(documentId, peerId) → { access, announce }`. Peer IDs are
  now **hex Ed25519 verifying keys**, not strings we choose, so name-based rules like
  `peerId.includes("storage-server")` no longer work.
- `repo.peerId` → `repo.id` (random UUID per Repo instance) and `backend.peerId` (signer key,
  possibly shared by several Repos).
- `repo.create()`, `repo.clone()`, `repo.import()`, `repo.delete()` return **Promises**.
- `handle.change()` returns a Promise (resolves once stored locally) and **rejects on write
  failure**. After a failed write the document rejects further local edits.
- `handle.whenReady()` and `handle.inState()` are removed. Handles from `find()`/`create()`
  are always ready. (`handle.isReady()` is *kept*, despite the README table: it is a synchronous
  boolean that turns false once the document is deleted. Verified in `spike/`.) `find()` rejects if the document is unavailable;
  `repo.query(id)` observes loading instead.
- Ephemeral messages: `senderId` is the authenticated *backend* peer; new `originId` is the
  sending `repo.id`. A Repo never receives its own broadcasts. Messages are limited to 64 KiB.
- New documents get 32-byte IDs. Existing 16-byte IDs and URLs keep working.
- Storage is a new IndexedDB database (`automerge-repo-subduction`, store `bytes`). There is
  **no automatic migration** from the v2 database.
- The Subduction IndexedDB adapter requires **one live backend per database, including
  across browser tabs**.
- The WebSocket adapter speaks the Subduction protocol. It **cannot talk to v2
  `automerge-repo-sync-server`-style servers**.

---

## 3. Inventory of affected code

### 3.1 Repo construction and networking

| Location | Today | Needed |
|---|---|---|
| `index.js:1-5` | Imports v2 slim repo + 3 adapter packages | Repo 3 slim, Subduction backend, storage, our MessagePort transport |
| `index.js:101-118` (`initializeRepo`) | `new Repo({ storage: IndexedDB, peerId, sharePolicy })`, fires `peerIdReceived` | Build `SubductionBackend` (see §4.1 for storage choice), `new Repo({ backend })`, fire `peerIdReceived` with `repo.id` |
| `index.js:121-130` (`setupMessageChannel`) | `MessageChannelNetworkAdapter` to SW | `MessagePortTransport` + `backend.addConnection(...)`; reconnect on `controllerchange` |
| `service-worker.js:1-5, 44-56` | v2 repo with IndexedDB, `sharePolicy` p2p only | Subduction backend with IndexedDB storage and a persistent signer |
| `service-worker.js:80-86` (`INIT_PORT`) | `addNetworkAdapter(new MessageChannelNetworkAdapter(port))` | `backend.acceptConnection(new MessagePortTransport(port), …)` |
| `service-worker.js:90-104` (`addSyncServer`) | WebSocket adapter added dynamically, waits for `peer-candidate` | Dynamic WebSocket adapters (§4.4) |
| `service-worker.js:420-423` (`handleStrateMatch`) | `find(url, { allowableStates: ["ready","unavailable"] })` + `isReady()` | `repo.query(url)` with a timeout, or `find()` in try/catch |
| `service-worker.js:429-441` | Builds import-map shims by iterating `AutomergeRepo` / `Automerge` exports | Re-check export lists (Repo 3 slim exports `Automerge`, `initializeWasm`, `initializeBase64Wasm`). Userland API breaks (§4.7). |
| `webstrates/coreFederation.js:1, 43-58` | `BrowserWebSocketClientAdapter` + `addNetworkAdapter`, waits on `'ready'` | Dynamic WebSocket adapters; wait on `adapter.connected()` |
| `webstrates/coreFederation.js:94-104` (`removeSyncServerFromRepo`) | Only updates bookkeeping (never disconnects) | Call `adapter.stop()`; this also fixes the existing leak |
| `p2p/P2PSetup.js:3-35, 79-80` | Third v2 Repo on the same IndexedDB, MessageChannel to SW, WebRTC adapter | See §4.5 |
| `p2p/WebRTCNetworkAdapter.js` | Subclass of v2 `NetworkAdapter` using `cborHelpers` | Rewrite as a Subduction `Transport` over `RTCDataChannel` |

### 3.2 Calls that become async

`repo.create()` / `repo.clone()` results that are used **without `await`** will break, because
code later calls `.change()` or reads `.documentId` on a Promise:

- `webstrates/coreVersioning.js:123` — `automerge.repo.create()`
- `webstrates/coreVersioning.js:176-177` — two `create()` calls
- `webstrates/coreVersioning.js:189` — `create()`
- `webstrates/coreVersioning.js:230` — `repo.clone(...)`
- `webstrates/coreVersioning.js:234` — `create()`
- `webstrates/importExport.js:267` — `create()` inside a loop

Already awaited (no change needed, re-check after the upgrade): `importExport.js:45, 163, 279-280`,
`coreAssets.js`, `service-worker.js` asset/cache creation.

### 3.3 `handle.change()` without await (fire-and-forget)

These still work but now return Promises that **can reject**. An unawaited rejection becomes an
unhandled-rejection error, and after one failed write the document refuses further local edits.
Each needs either `await` or a `.catch(err => console.error(...))`, plus a decision about how to
surface "this strate is now read-only" to the user:

- `webstrates/coreDocument.js:26` — **hot path**: every DOM mutation goes through here
- `webstrates/cache.js:64, 68, 71, 77, 82`
- `webstrates/coreAssets.js:63, 111`
- `webstrates/data.js:95, 104, 113, 140`
- `webstrates/importMap.js:61, 66, 71, 76, 83`
- `webstrates/coreFederation.js:14, 25`
- `webstrates/coreVersioning.js:89`

**Verified (`spike/test/repoBasics.test.js`):** `handle.doc()` reflects a change synchronously
after `change()` returns, before its Promise resolves, so `coreDocument.js` and the
DOM↔Automerge sync keep working.

### 3.4 Peer identity and ephemeral messages

| Location | Today | Needed |
|---|---|---|
| `index.js:110`, `userObject.js:43`, `clientManager.js:29` | `peerIdReceived` carries the string peer ID chosen by us; it becomes `clientId` | Carry `repo.id` (unique per tab). `backend.peerId` can be shared, so it is unsuitable as a client ID. |
| `index.js:288-296` | `ephemeral-message` → `coreEvents 'message'` with `messageObj.senderId` | Use `messageObj.originId` (the sending Repo). Keep the uuid dedup. |
| `webstrates/signaling.js:55-64, 81` | Uses the sender ID passed from `index.js` | Follows from the line above, no direct change. Check message sizes against the 64 KiB limit. |
| `webstrates/peerHandler.js:24` | `rootHandle.broadcast(ping)` | Unchanged API, but **[verified, §9]** that the service worker relays ephemeral messages between tabs and to/from sync servers (v2 did this implicitly). |

### 3.5 Things not affected

- `coreUtils.getLocationObject()` (splits the ID on `-`). New 32-byte IDs are longer but contain
  no `-`. **[verified, §9]** the encoding of `handle.documentId` for new documents.
- Patch handling (`consolidateAutomergePatches`, `generateOpsFromPatch`). Automerge core patch
  format is unchanged in 3.5. Run the existing tests to confirm.
- Change events: `handle.on('change', { doc, patches })` keeps the same shape. `patchInfo.source`
  now distinguishes `"change" | "changeAt" | "merge" | "loadIncremental"`, which we could use to
  replace the `window.suppressChanges` flag later (optional).

---

## 4. Design decisions

### 4.1 Who owns the IndexedDB storage (blocking decision)

Today **every tab, the service worker, and the P2P page** each open their own v2 Repo on the
same IndexedDB database. The Subduction storage adapter explicitly forbids this ("one live
backend per database, including across browser tabs").

Options:

- **A. The service worker owns storage (recommended to spike first).** The SW runs the only
  IndexedDB-backed backend and holds all sync-server connections. Tabs and the P2P page run a
  `SubductionBackend` with in-memory storage (`DummySubductionStorageAdapter` or a small
  adapter of our own) and connect to the SW over a `MessagePort` transport.
  - Pros: one copy of data, one set of server connections. This matches how assets and cache
    already work (served by the SW).
  - Risks: (1) A tab's `change()` resolves when stored *in tab memory*, so closing a tab right
    after an edit could lose it before it reaches the SW. Mitigate by awaiting
    `repo.flush()` / sync to the SW on `visibilitychange`/`pagehide`, and measure the window.
    (2) Browsers terminate idle service workers. The tab must detect a dead port and
    reconnect (heartbeat + `controllerchange`), and ideally send traffic often enough to keep
    the SW alive while a strate is open. (3) Opening a strate with an empty tab cache means a
    full sync from the SW every load. Measure the load time on large strates.
- **B. Leader election per origin.** Tabs use the Web Locks API, and the lock holder owns
  IndexedDB. Other tabs connect to the leader. This is more complex and still has a handover
  window.
- **D. Shared database, every context linked to the SW (recommended after Phase 0, see §9).**
  The same as today's storage layout, plus Subduction connections to the SW.
- **C. One database per context** (`new IndexedDBStorageAdapter({ database: "ms-<id>" })`).
  This is simple but duplicates every strate per tab and leaks databases. Rejected unless A
  fails.

Decide after the Phase 0 spike.

### 4.2 Signers and sync policy

- **Service worker:** a persistent identity via `createWebCryptoSigner()` from
  `@automerge/subduction`, so its peer ID is stable across restarts.
- **Tabs / P2P page:** the in-memory signer (default) is fine.
- **`sharePolicy` → `syncPolicy`.** Today:
  - Tabs: share with `storage-server`, `service-worker`, `p2p`.
  - SW: announce only to `p2p`.

  v2 `sharePolicy` controls *announcing*. That maps to Subduction's `announce` flag, while
  `access` stays `true`. Since peer IDs are now keys, keep a `Set` of trusted peer IDs filled
  from the values that `addConnection` / `acceptConnection` resolve to (we know which transport
  is the SW, a server, or a P2P peer), and have `syncPolicy` check membership. If we take
  option 4.1-A, the simplest first step is the default (sync everything), because tabs only
  ever connect to the SW.

### 4.3 MessagePort transport (tab ↔ SW, P2P page ↔ SW)

Subduction's `Transport` interface is small:

```js
// sendBytes(bytes): Promise<void>; recvBytes(): Promise<Uint8Array>;
// disconnect(): Promise<void>; onDisconnect(cb): void
```

Write `webstrates/messagePortTransport.js` (module pattern, `'use strict'`):

- `sendBytes` → `port.postMessage(bytes, [bytes.buffer])` (copy first if the buffer is shared).
- `recvBytes` → an async queue fed by `port.onmessage`.
- `disconnect` / `onDisconnect` → close the port; also detect death via heartbeat, since
  MessagePorts do not signal closure when the SW is terminated.
- Tab side: `backend.addConnection(transport, { serviceName: "mywebstrates-sw" })`.
- SW side: `backend.acceptConnection(transport, { serviceName: "mywebstrates-sw" })`.
- **[verified, §9]** `TransportAudience` semantics for `serviceName` on both the connecting and the
  accepting side, and whether tabs can pin `expectedPeerId` to the SW's persistent key
  (the SW could send its key in the `INIT_PORT` reply).

Unit-test it in Node with `MessageChannel` from `node:worker_threads`, two `SubductionBackend`s
and `DummySubductionStorageAdapter`.

### 4.4 Dynamic sync servers (federation)

Network adapters are only accepted at backend construction, but federation adds and removes
servers at runtime (`addSyncServer`, `meta.federations`, `/s/{id}@{host}` URLs). Plan:

- Create a `WebSocketNetworkAdapter` per server and start it ourselves with
  `adapter.start((t, a) => backend.addConnection(t, a))`, keeping it in a `Map<uri, adapter>`.
  Remove with `adapter.stop()`. **Verified** against real servers; see `spike/syncServers.js`
  and §9.
- Replace the `'ready'` / `'peer-candidate'` waits with `adapter.connected()` (with a timeout,
  so offline use does not hang page load).
- Keep the user-facing API (`webstrate.addSyncServer`, `removeSyncServer`, `getSyncServers`,
  `syncServerAdded`/`syncServerRemoved` events) unchanged.

### 4.5 P2P (WebRTC)

- Replace `WebRTCNetworkAdapter` (v2 `NetworkAdapter`) with `webrtcTransport.js` implementing
  `Transport` over the `RTCDataChannel`. Keep the existing chunking for large messages
  (data channels have message-size limits); drop the v2 `arrive`/`welcome` handshake, since
  Subduction authenticates the transport itself.
- Offering side: `addConnection`; answering side: `acceptConnection`. Use a fixed
  `serviceName` (e.g. `"mywebstrates-p2p"`), or put the peer ID into the SDP QR payload and use
  `expectedPeerId`.
- `P2PSetup.js` must stop opening its own IndexedDB backend (see §4.1). Under option A it uses
  an in-memory backend that bridges P2P ↔ SW. **[verify]** that Subduction relays documents
  across a middle node (P2P peer ↔ P2P page ↔ SW). Otherwise, the P2P transport should be
  handed to the SW instead (RTC connections cannot be created in a SW, so this would need a
  MessagePort-relayed transport).

### 4.6 Sync servers (infrastructure)

Every server a strate federates with must run a **Subduction server**. v2 sync servers will
silently fail to sync with migrated clients. Options:

- Run a Subduction server next to each existing v2 server (different host or path) and
  switch the default `wss://{remoteHost}` mapping to it.
- Investigate `@automerge/automerge-repo-subduction-bridge` (`2.6.0-subduction.0`), which may
  bridge v2 peers and Subduction. **[verify]** what it actually does and whether it is still
  maintained against 3.0.0-beta.0.

Existing `meta.federations` entries are hostnames. Decide whether they implicitly point at the
new server or need rewriting (a one-off migration of root docs).

### 4.7 Userland / webstrate compatibility

`service-worker.js:439-440` exposes `@automerge/automerge` and `@automerge/automerge-repo` in
every strate's import map, and `window.automerge.{repo, rootHandle, contentHandle}` are
reachable from webstrate code. Webstrate code that calls `repo.create()` synchronously, uses
`whenReady()`, or reads `senderId` will break.

- Write release notes listing the breaking changes (§2).
- Optional: a thin compat layer on `window.automerge.repo` that logs a `console.warn`
  deprecation for removed methods (consistent with our error-handling conventions).
- Audit the codestrates under `../../mount/` (and the public prototypes used with
  `?prototypeUrl=`) for direct Automerge API usage before release.
  **Done for `mount/` (2026-12-04):** no direct Automerge use (no `automerge`, `Automerge`,
  handles or repo calls in 683 files). They use the client/signaling APIs heavily (`clientId`
  ×403, `clients`, `clientJoin`/`clientPart`, `signal`, `signalStream`), which the migration
  re-plumbs (§3.4: `clientId` becomes `repo.id`, sender from `originId`). Nothing parses the
  `clientId` format or the peer ID prefixes. The functional tests should cover client events and
  signaling before Phase 3. The public `?prototypeUrl=` prototypes are not audited yet.

### 4.8 Migrating existing local data

Users have strates that exist **only** in their browser (no sync server). These must not be
lost.

1. On the first start of the new service worker, check for the v2 IndexedDB database
   (v2 adapter default: database `automerge`, store `documents`).
2. Read it directly (no v2 dependency). Keys are `[documentId, "snapshot" | "incremental", hash]`,
   values are binary chunks. Skip `sync-state` and `storage-adapter-id` entries.
   **[verified, §9]** the exact key layout against `automerge-repo-storage-indexeddb@2.5.5` source.
3. For each document ID, concatenate the chunks, `Automerge.load` them (snapshots first, then
   `loadIncremental` the rest), and `repo.import(Automerge.save(doc), { docId })` so that
   **IDs are preserved**. Root docs reference content, asset and cache docs by ID, and URLs
   reference root IDs.
4. Mark migration done (e.g. a key in the new database or `localStorage` in a tab). **Do not
   delete** the old database in this release; offer a manual cleanup later.
5. Log progress, and fail loudly per document instead of aborting the whole migration.

**[verified, §9]** that `repo.import(binary, { docId })` accepts legacy 16-byte IDs.

As a backstop, document the existing export flow (`importExport.js`, zip export) so users can
export from the old version before upgrading.

### 4.9 Build

- Initialise Subduction WASM alongside Automerge in `index.js`, `service-worker.js` and
  `P2PSetup.js`. Prefer `@automerge/subduction/wasm-base64` (it exists in the package's
  exports) plus the slim entry, mirroring how we inline Automerge's WASM today. This avoids
  `vite-plugin-wasm` and keeps the service worker build self-contained (it must work without
  module imports in Firefox). **[verified, §9]** the init function exported from `wasm-base64`.
- `vite.config.ts`: keep the slim-import replacements. Add one for `@automerge/subduction` →
  `/slim` if any dependency imports the full entry (the backend already imports
  `@automerge/subduction/slim`). Exclude the Automerge/Subduction packages from
  `optimizeDeps` for `npm run dev`, as the Subduction README recommends.
- `package.json` `overrides`: pin `@automerge/automerge` to `3.5.0`, and add
  `@automerge/subduction` so only one WASM engine is bundled.
- `service-worker.js`: bump `CACHE_NAME` (`v654` → `v655`) and update `FILES_TO_CACHE` if
  chunk names change.
- Check bundle size before and after; two WASM blobs are now inlined.

---

## 5. Phased plan

Each phase ends in a working, committed state on the branch.

### Phase 0 — Spike (throwaway, ~1–2 days)

Goal: answer every **[verify]** above before committing to the design.

1. Standalone page and SW in `scratch/` (not committed) using Repo 3 + Subduction with a
   MessagePort transport, Option 4.1-A.
2. Measure: tab-close data-loss window, SW termination and reconnect, load time for a large
   strate (pick a real one from `mount/`).
3. Confirm: synchronous `doc()` after `change()`, ephemeral relay tab→SW→tab, relay across a
   middle node, `import({ docId })` with 16-byte IDs, manual `adapter.start()`, WASM base64 init
   inside the SW build.
4. Stand up a local Subduction server and connect to it.

**Exit:** a decision on §4.1 and §4.5, written back into this document.

### Phase 1 — Dependencies and build

1. Update `package.json` per §1. `rm -rf node_modules package-lock.json && npm install`.
2. Vite config changes (§4.9). WASM init in all three entry points.
3. `npm run build` succeeds (the app is expected to be broken at runtime).

### Phase 2 — Transports and backend wiring

1. `webstrates/messagePortTransport.js` + tests (§4.3).
2. Service worker: Subduction backend (IndexedDB, WebCrypto signer), `INIT_PORT` →
   `acceptConnection`.
3. `index.js`: backend per §4.1 decision, `setupMessageChannel` → `addConnection`, reconnect
   logic, `peerIdReceived` with `repo.id`.
4. `handleStrateMatch`: replace `allowableStates` / `isReady()` with `query()` + timeout.

**Exit:** `/new` creates a strate, editing persists across reload, and two tabs on the same
strate sync.

### Phase 3 — Async API fixes

1. Await all `create()` / `clone()` call sites (§3.2).
2. Add error handling to every unawaited `change()` (§3.3); make `coreDocument.js` surface
   write failures (console error + a visible "read-only" state).
3. Ephemeral messages: `senderId` → `originId` (§3.4).

**Exit:** versioning (tag, restore, copy), asset upload, cache, import/export zip, `data`
API, import map editing, signaling and the peer list all work in two tabs.

### Phase 4 — Federation and sync servers

1. Dynamic WebSocket adapters in SW and `coreFederation.js` (§4.4), including real removal.
2. Local Subduction server for development. Document how to run it in `README.md`.
3. Decide and implement the server rollout strategy (§4.6).

**Exit:** `/s/{id}@{host}` loads from a Subduction server, and `addSyncServer` /
`removeSyncServer` behave correctly.

### Phase 5 — P2P

1. `p2p/webrtcTransport.js` replacing `WebRTCNetworkAdapter.js`.
2. `P2PSetup.js` per §4.5 decision.

**Exit:** two devices sync a strate over the QR-code flow with no server.

### Phase 6 — Data migration

1. v2 → v3 storage migration in the SW (§4.8).
2. Test with a copy of a real browser profile containing local-only strates, legacy
   (root-only) strates, assets and cache items.

**Exit:** after the upgrade, every previously local strate opens at the same URL with full
history and assets.

### Phase 7 — Hardening and release

1. Update tests (§6), `README.md`, `AGENTS.md` (dependency list, gotchas, cache version),
   and release notes for webstrate authors (§4.7).
2. Audit `mount/` codestrates for direct Automerge API usage.
3. Bump `CACHE_NAME`. Manual test matrix in Chrome, Firefox and Safari (SW module support,
   WebCrypto signer persistence, IndexedDB).

---

## 6. Testing

- **Existing:** `test/consolidateAutomergePatches.test.js`, `test/generateOpsFromPatch.test.js`,
  `test/cookies.test.js`. These must keep passing unchanged.
- **New unit tests (Vitest, Node):**
  - `messagePortTransport.test.js`: two backends over `worker_threads.MessageChannel`, a
    document created on one is found on the other, ephemeral messages pass both ways, and
    disconnect is detected.
  - `storageMigration.test.js`: build a v2-layout database in `fake-indexeddb` (already a dev
    dependency), run the migration, assert the IDs and contents.
  - `syncPolicy.test.js` if a non-default policy is used.
- **Manual matrix:** new strate, legacy strate, tagged versions, assets, caching, federation
  add/remove, offline edit then reconnect, two tabs, SW restart (DevTools → stop SW) during
  editing, P2P.

---

## 7. Risks and rollback

| Risk | Impact | Mitigation |
|---|---|---|
| Repo 3 / Subduction is beta ("not yet ready for production") | API churn, bugs | Pin exact versions; keep this on a branch until a stable release; track the changelog. |
| Data loss when migrating local-only strates | Severe | Non-destructive migration (§4.8), keep the old DB, export backstop. |
| Edits lost between tab-memory store and SW persistence (Option A) | Moderate | Measure in Phase 0; flush on `pagehide`; fall back to Option B. |
| Sync servers not migrated in time | Federation broken | Ship only after Subduction servers are running for the default hosts. |
| Webstrate code using the old API | Broken strates | Release notes, `mount/` audit, optional compat warnings. |
| Write failure makes a strate read-only | Users stuck | Surface the state clearly; reload reopens the document. |
| Bundle size from a second WASM engine | Slower first load | Measure; SW caches the bundle after the first load. |

**Rollback:** deploying the previous build (with a higher `CACHE_NAME`) restores v2. The v2
IndexedDB database is left untouched by the migration, but **edits made after the upgrade
exist only in the Subduction database** and would be lost on rollback unless exported.

---

## 8. Open questions

1. Storage ownership: Option A, B or C (§4.1)?
2. Who runs the Subduction servers for the existing hosts, and when (§4.6)?
3. Is a compat layer for webstrate authors worth it, or are release notes enough (§4.7)?
4. Should we wait for a non-beta Repo 3 before merging to `main`, and only keep this branch
   current until then?

---

## 9. Phase 0 findings

The spike lives in `spike/`: its own `package.json` with the beta packages, so the app keeps
running on v2. Run it with `cd spike && npm install && npm test` (assertions) and
`npx vitest run -c vitest.probes.config.js` (exploratory probes that print measurements).
The root `npm test` excludes `spike/`.

| Question | Result | Test |
|---|---|---|
| `create()` / `clone()` return Promises | Confirmed | `repoBasics` |
| `doc()` updated synchronously after `change()` | **Yes** | `repoBasics` |
| `change` event shape `{ doc, patches, patchInfo }` | Unchanged; `patchInfo.source` is `"change"` for local edits | `repoBasics` |
| `isReady()` removed | **No**, it is kept (README is wrong) | `repoBasics` |
| New document ID format | Short v2 form (16 random bytes + 16 zero bytes, shown as 16). Strate URLs look the same. | `repoBasics` |
| `find()` on a missing document | Rejects with "Document … is unavailable"; `query()` reports `unavailable` | `repoBasics` |
| `import(binary, { docId })` with a legacy 16-byte ID | Works; ID and full history preserved | `repoBasics`, `storage` |
| Custom transport added after construction (`addConnection` / `acceptConnection`) | Works with a ~80-line `MessagePortTransport` (`spike/test/helpers.js`), `serviceName` audience on both sides | `messagePortTransport` |
| Documents and edits sync tab ↔ SW | Works both ways | `messagePortTransport` |
| Documents relay tab A → SW → tab B | Works, **but only once the SW has the data**. A tab pushes new documents to the SW on its own, yet `create()` resolves before that happens. An immediate `find()` from another tab fails. | `messagePortTransport`, `probes/relay`, `probes/pushLatency` |
| How to wait for the SW | `remote-heads` event + `handle.getSyncInfo(swPeerId).lastHeads`. Prototype `whenSyncedWith(handle, peerId)` in `spike/test/helpers.js`. In-process latency 1–40 ms. | `probes/pushLatency` |
| Ephemeral messages | Delivered tab ↔ SW **and relayed tab → SW → tab**. `senderId` = backend peer ID, `originId` = `repo.id`. Never echoed to the sender. | `messagePortTransport` |
| Reconnect after SW connection loss | A fresh `addConnection` syncs edits made while disconnected | `messagePortTransport` |
| Subduction IndexedDB storage persists across restart | Yes (fake-indexeddb) | `storage` |
| v2 → v3 data migration (§4.8) | Prototype `spike/storageMigration.js` reads the raw v2 database (no v2 dependency) and imports with original IDs. Tested on data written by the app's real v2 adapter: IDs, cross-document references, history, binary assets intact; v2 database untouched; idempotent. | `storage` |
| Two live backends on one IndexedDB database | No live visibility of each other's edits without a connection, but **no corruption** in fake-indexeddb: a fresh backend sees both merged (content-addressed records). The README's warning is about uncoordinated deletes/compaction. | `probes/sharedDatabase` |

### Consequences for the plan

- **New pattern needed:** anywhere a document is created and then used from another context
  must wait for the SW first: `coreVersioning.js` (`window.open` of a new copy/version),
  `importExport.js:218` (open the imported strate), and new strates created via `/new`. Use
  `whenSyncedWith` (or `query()` and wait for `ready` on the opening side).
- **§4.1 gets a fourth option, D:** keep the shared IndexedDB in every context (as today) *and*
  link every context to the SW. Confirmed in Chrome below; it is now the recommendation.
- `isReady()` call sites can stay.

### Browser findings (Chrome, `spike/browser/`)

The harness is a page plus a module service worker, mirroring the app's setup. The SW owns
IndexedDB with a WebCrypto signer, and pages connect over `MessagePortTransport`. Query
parameters: `storage=memory|idb` picks Option A or D, and `heartbeat=<ms>` sets the heartbeat
(0 = off). Run it with `cd spike && npm run browser` (dev, port 3334), or
`npm run build:browser && npm run preview:browser` (production build, port 3335). Everything is
exposed on `window.spike`.

| Question | Result |
|---|---|
| Both WASM engines from base64, page and module SW, no `vite-plugin-wasm` | **Works** in dev and in a production build (self-contained SW like `vite_sw.config.ts`). Init: Automerge ~150–260 ms, Subduction ~75 ms. |
| Vite config | Use slim aliases for `@automerge/automerge`, `-repo`, `subduction`. Excluding those from `optimizeDeps` (as Subduction recommends) **requires** `optimizeDeps.include: ['eventemitter3', 'debug', 'bs58check', 'cbor-x']`, or dev fails with "eventemitter3 does not provide an export named 'default'". See `spike/vite.browser.config.js`. |
| Bundle size | The Subduction base64 WASM adds ~2.5 MB to **each** bundle. Spike: 7.8 MB per file (2.7 MB gzip). The app today: `index.js` 4.3 MB, `service-worker.js` 5.2 MB, so expect ~6.8 MB / ~7.7 MB. |
| `createWebCryptoSigner()` in a SW | **Works, and the peer ID survives SW restarts.** |
| Tab A creates → SW → tab B finds | Works: `create` 27 ms, SW confirms at 51 ms, B's `find` 52 ms. Edits and ephemeral messages (with `originId`) relay through the SW. |
| Option A data loss on tab close | **Not observed.** 1, 50, and 500 × 2 KB edits followed by a *synchronous* navigation away all reached the SW: the sends happen within the same task and are delivered before unload. |
| SW idle termination | Chrome stopped the idle SW after <48 s. **Edits then silently go nowhere:** the MessagePort is dead and nothing errors. |
| Recovery | A message to the controller wakes a new SW; the page sees a new boot ID, makes a new `addConnection`, and the edits made while the SW was down **do** reach it. |
| `whenSyncedWith` after a reconnect | **Unreliable:** `getSyncInfo(swPeerId)` stays stale and no new `remote-heads` fires, even though the SW has the data. Use an explicit "do you have these heads?" request to the SW (`handle.hasHeads(heads)` on the SW side) instead of, or as a fallback to, `remote-heads`. |
| Heartbeat keeps the SW alive | Yes: a 2 s heartbeat (`controller.postMessage`) kept the same SW alive for 51 s+. Background tabs throttle timers (to ~1/min after 5 min hidden), so the restart detection above is still required. |
| Connection leak in the SW | A closed or reloaded tab sends no close, so the SW keeps its connection: 6 "connections" for 1 open tab. The SW needs per-port liveness (expire ports whose page stops heart-beating). |
| Option D: two tabs + SW on one IndexedDB database | **Works.** 2 × 1000 concurrent edits (enough to trigger compaction); after reloading, both tabs and the SW load identical heads and all 2001 changes, with no storage errors. Deletes were not tested, but the app never calls `repo.delete()`. Awaiting each `change()` on IndexedDB costs ~7 ms. |
| Subduction's built-in `makeMessagePortTransport(port)` | Syncs, but **a disconnect does not propagate to the other side**. Keep our own `spike/messagePortTransport.js`. |

### Recommendation for §4.1

**Option D** (every context keeps the shared IndexedDB database and connects to the SW)
is the most robust. A tab never depends on the SW being alive to persist its edits, and loading
a strate does not need a full sync from the SW. Option A also worked, with no data loss observed,
but every edit made while the SW is down only exists in tab memory until the reconnect.
Either way we need: a heartbeat, boot-ID-based reconnects, per-port expiry in the SW, and an
explicit "has the SW got these heads?" request before `window.open` of a new strate.

### Federation findings (real `subduction_cli` servers)

Server: the official `subduction-macos-aarch64-0.22.0` binary from the
[`v0.22.0-nightly.2026-11-04`](https://github.com/inkandswitch/subduction/releases/tag/v0.22.0-nightly.2026-11-04)
release (sha256 `25ed13fd…3c01`, matches GitHub's published digest). **Server and client versions
must be paired by release date:** CLI and `@automerge/subduction` are versioned independently
(CLI 0.22.0 ↔ WASM 0.27.0, the one the backend pins; CLI 0.23.0 ↔ WASM 0.28.0).

Run two servers for the tests (key files: `openssl rand -hex 32 > key-a`):

```sh
subduction server --socket 127.0.0.1:8081 --service-name localhost:8081 --data-dir data-a --key-file key-a
subduction server --socket 127.0.0.1:8082 --service-name localhost:8082 --data-dir data-b --key-file key-b
cd spike && npx vitest run test/federation.test.js
SUBDUCTION_BIN=/path/to/subduction npx vitest run test/serverRestart.test.js   # spawns its own on :8083
```

`--service-name` must equal the host the client connects to (`localhost:8081`). The WebSocket
adapter uses the URL's host as the service name, and the server defaults to its socket address.
For the real deployment this means `--service-name <public host>`.

| Question | Result | Test |
|---|---|---|
| Adding/removing sync servers at runtime (§4.4) | **Works** by driving `WebSocketNetworkAdapter.start(connect)` ourselves with `connect = (t, a) => backend.addConnection(t, a)`, and `stop()` to remove. Prototype: `spike/syncServers.js` (add/remove/list/status, connect timeout, retries keep going in the background). | `federation` |
| Load a strate created elsewhere via the server (`/s/{id}@{host}`) | Works | `federation` |
| Live edits both ways through a server | Works | `federation` |
| Server persistence | Documents are found by a new client after the creator is gone, and after a server restart | `federation`, `serverRestart` |
| Federation across servers A and B | A client on both makes a document available on both, and **while it is online** it bridges live edits between them. **Servers do not sync with each other:** with no bridging client, an edit via B never reaches A. This matches today's model, where federation is client-driven. | `federation` |
| `removeSyncServer` | Actually disconnects now (today it never did). Edits made while removed sync when the server is re-added. | `federation` |
| Ephemeral messages through a server | Work, with `originId` | `federation` |
| Unreachable server | `add()` rejects after the timeout; local work is unaffected; the adapter keeps retrying | `federation` |
| `find()` of an unknown document with a server connected | Rejects ("unavailable"); does not hang | `federation` |
| Server restart | Clients reconnect on their own (retry with backoff), the server keeps its peer ID (key file), and edits made while it was down sync afterwards | `serverRestart` |
| Tab → SW → server (the app's topology) | **The SW forwards a tab's lookup to its servers.** A tab finds a remote strate that the SW never opened, and live edits from another device reach the tab. | `federation` |
| Chrome SW → real server | Works: Chrome tab → spike SW → server → Node "other device" (`probes/otherDevice.mjs`), and the other device's edit comes back live | manual, `spike/browser` |

**Lookups are only forwarded over connections a node opened itself** (`addConnection`), never over
ones it accepted (`acceptConnection`): 10/10 vs 0/10 in `probes/forwarding2.test.js`. The SW
connects *out* to servers, so their documents are found through it. Tabs connect *in*, so a
document that only exists in tab A is not found by tab B until A has pushed it. Two ways to deal
with this:
- Option D (shared IndexedDB) makes it mostly moot. Still wait for the SW before `window.open`.
- Invert the tab ↔ SW direction (the SW calls `addConnection`, the tab accepts). Then the SW also
  forwards lookups to tabs. Worth trying when the P2P page is ported (§4.5).

### Still open

- Firefox and Safari: module service workers, WebCrypto signer, the same experiments.
- WebRTC transport and relay across the P2P page (§4.5).
- Real strates: load time and memory for a large codestrate from `mount/`.
- Production servers (§4.6): deploying `subduction_cli` behind TLS (`wss://`), choosing
  `--service-name`, and whether the existing hosts' names can be reused.
