# Differences from Webstrates

MyWebstrates is a local-first reimplementation of [Webstrates](https://github.com/Webstrates/Webstrates)
(the server-based original, with ShareDB/OT), forked in February 2024. Its client-side fixes and
features since then have been ported where they fit; this file records what was not, what works
differently on purpose, and what is still open. How the sync layer itself works is in
`MIGRATION.md`.

## Not ported: they need a trusted server

Porting these would bring back a central authority, which the project exists to avoid.

| Feature | Why |
|---|---|
| Permissions (`data-auth`, `webstrate.permissions`, `user.permissions`) | Enforcement needs a gatekeeper. A peer that holds a document can read and write it, and that cannot be revoked afterwards. Needs an encryption/capability design, not a port. |
| Invites | Only meaningful if something enforces the absence of an invite; same as permissions. |
| `user.history()` | A query over a central op log of all webstrates; no peer has that. |
| Messages (`webstrate.message()`, `messages`, `deleteMessage`) | Store-and-forward to offline recipients is a server's job. |
| `user.signal()` (signals across webstrates) | Needs presence routing to strates the sender is not in. |
| `searchAsset()` | Webstrates indexes CSV/JSON assets on the server. Local search would be a new feature. |
| HTTP API (`?apiCall`), `?acceptInvite` | External access to a document needs a server; a service worker only serves its own origin. |
| `keepAlive.js` | Specific to one WebSocket. |

**User identity.** Permissions, invites, `user.history()`, messages and cross-device cookies all
rest on a persistent user identity across devices. `webstrates/userObject.js` is a placeholder:
the user is the local peer. A peer-to-peer identity (keys, linking devices) is research, not
backlog.

## Different on purpose

- **Versions** come from Automerge's history: `webstrate.version` counts changes, and under
  concurrent editing there is no total order as with Webstrates' op log. `getOps(from, to)` has no
  equivalent of the same shape.
- **`dataSaved()`** resolves once the changes are stored on this device (safe to close or reload),
  not when a server acknowledges them.
- **Connection events** (`connect`, `disconnect`, `reconnect`) and `getSyncServerStatus()` are per
  sync server: a strate can have several, or none, and being offline is normal.
- **Sync servers** are named in the strate's address (`/s/{id}@{server}/`) and in its root
  document (`addSyncServer`). A device finds a strate it does not have through the server in the
  address. Transcluded strates are strates of their own, with their own servers.
- **Strate IDs** cannot be chosen: `?copy`, `copy()` and `newFromPrototype…` make new IDs.
  `?copy&local` and `copy({ local: true })` keep a copy off the original's servers.
- **Version pages** (`/s/{id}/{version|tag}/`) show the version without editing or updating it, as
  in Webstrates; their assets are the version's, and relative iframe addresses (transcluded
  strates) resolve as in the live strate. They are not clients of the strate.
- **Cookies**: `cookie.here` works as in Webstrates; `cookie.anywhere` stays on the device.
- **Storage**: everything lives in the browser. Where a browser does not allow that (some
  private windows, blocked site data) the app cannot run, and says so.

## Open issues

- **Deep DOM trees are slow to sync** (also before the move to automerge-repo 3): 600 nested
  elements take ~7.5 s to reach another page in Chrome, ~17 s in Firefox (200: ~1 s).
- **A strate's documents are what its root and content documents name**, so a strate can name
  another strate's documents (content, assets), and its servers then get them; so can strate code
  that looks documents up. Only a problem with untrusted authors, as is running their code at all.
- **Safari: a page that writes a bare number as the document hangs** (`fuzzing.test.js`,
  "documents that are not JsonML", case `number`). Skipped in Safari; cause not found.
- **A page that did not receive changes after loading** (seen once, 2026-12-08): two tabs were
  reloaded at about the same time, and one received no changes from the other until it was
  reloaded (its own changes did reach the service worker). Not reproduced, in the browser or in a
  test (`repoSetup.test.js`, "pages loaded at the same time"). The tabs were driven by a browser
  extension that also wrote a favicon `<link>` into the strate.
- **`/p2p` breaks on hosts that redirect `*.html`** ("clean URLs"): the service worker caches the
  redirect for `p2p/P2PSetup.html`, and Chrome refuses it for a navigation.

## Parked

- **Cross-device `cookie.anywhere`** without a full identity: a per-device user document that the
  user syncs through their own server would do.
- Webstrates' rule that setting a cookie to `undefined` removes it (`6d55cdd`) is not ported yet.
