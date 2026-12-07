'use strict';

// The one place that knows how Automerge repos are set up: WASM initialisation, storage,
// the page <-> service worker channel and sync server connections. Used by the page (index.js),
// the service worker and the P2P setup page.
//
// automerge-repo 3 on the Subduction backend (MIGRATION.md). Every context (pages, the service
// worker, the P2P page) opens the same IndexedDB database and pages also connect to the
// service worker over a MessagePort (MIGRATION.md §4.1, Option D).

import * as AutomergeRepo from "@automerge/automerge-repo/slim";
import { automergeWasmBase64 } from "@automerge/automerge/automerge.wasm.base64";
import { initSync as initializeSubduction, createMemorySigner, createWebCryptoSigner } from "@automerge/subduction/slim";
import { wasmBase64 as subductionWasmBase64 } from "@automerge/subduction/wasm-base64";
import { SubductionBackend, syncRule, syncAll } from "@automerge/automerge-repo-subduction";
import { IndexedDBStorageAdapter } from "@automerge/automerge-repo-subduction-storage-indexeddb";
import { WebSocketNetworkAdapter } from "@automerge/automerge-repo-subduction-network-websocket";
import { messagePortTransport } from "./messagePortTransport.js";

const coreRepoModule = {};

const SERVICE_WORKER = "mywebstrates-sw";
const DEFAULT_CONNECT_TIMEOUT = 10000;
const HEARTBEAT_INTERVAL = 2000;
// A page connection the service worker has not heard from for this long is closed.
const PAGE_CONNECTION_TIMEOUT = 30000;

/** The automerge-repo namespace (Repo, Automerge, splice, ...). */
coreRepoModule.AutomergeRepo = AutomergeRepo;

const backends = new WeakMap(); // repo -> SubductionBackend

const writeErrorListeners = new Set();
const drafts = new Map(); // handle -> draft document of the change in progress

function reportWriteError(error, handle, context) {
	console.error(`Failed to change document ${handle?.documentId}`, error);
	for (const listener of writeErrorListeners) {
		try {
			listener(error, handle, context);
		} catch (listenerError) {
			console.error(listenerError);
		}
	}
}

/**
 * Registers a listener for failed document changes: (error, handle, context) => void.
 * The service worker has no page to show errors in, so this is a plain callback, not an event.
 */
coreRepoModule.addWriteErrorListener = (listener) => {
	writeErrorListeners.add(listener);
};

/**
 * Changes a document. Use this instead of handle.change() everywhere.
 *
 * Returns automerge-repo's Promise, which resolves once the change is stored locally and can
 * reject later (e.g. on a storage error; the document then refuses further local edits).
 * Failures are reported to the write-error listeners. A synchronous failure (e.g. the change
 * function throws) is rethrown; an asynchronous one rejects the returned promise, which is
 * marked handled so fire-and-forget callers do not cause unhandled rejections.
 * @param {DocHandle} handle
 * @param {(doc) => void} changeFn
 * A change of a document made while another change of it is running joins that change.
 * @param {object} [context] Passed to write-error listeners, e.g. { ops } for DOM edits.
 * @returns {Promise<void>}
 */
coreRepoModule.change = (handle, changeFn, context) => {
	const draft = drafts.get(handle);
	if (draft) {
		// A change of a document whose change is already running (e.g. from an event handler
		// during a batched DOM edit) joins that change instead of nesting one. Its failure is
		// reported here: callers like event dispatchers may swallow the exception.
		try {
			changeFn(draft);
		} catch (error) {
			reportWriteError(error, handle, context);
			throw error;
		}
		return Promise.resolve();
	}
	let result;
	try {
		result = handle.change((doc) => {
			drafts.set(handle, doc);
			try {
				changeFn(doc);
			} finally {
				drafts.delete(handle);
			}
		});
	} catch (error) {
		reportWriteError(error, handle, context);
		throw error;
	}
	const promise = Promise.resolve(result);
	promise.catch((error) => reportWriteError(error, handle, context));
	pendingWrites.add(promise);
	promise.finally(() => pendingWrites.delete(promise)).catch(() => {});
	return promise;
};

// Changes not yet stored locally.
const pendingWrites = new Set();

/**
 * Resolves once every change made so far is stored locally; rejects if one of them failed.
 * @public
 */
coreRepoModule.whenWritten = async () => {
	while (pendingWrites.size > 0) {
		await Promise.all([...pendingWrites]);
	}
};

/** The draft of the change of `handle` in progress, if any (reads during a change see it). */
coreRepoModule.draftOf = (handle) => drafts.get(handle);

const base64ToBytes = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

let wasmInitialized;
/** Initialises the Automerge and Subduction WASM engines (once per context). */
coreRepoModule.initializeWasm = () => {
	wasmInitialized ??= (async () => {
		await AutomergeRepo.initializeBase64Wasm(automergeWasmBase64);
		initializeSubduction({ module: base64ToBytes(subductionWasmBase64) });
	})();
	return wasmInitialized;
};

/**
 * Creates the repo of a context.
 * @param {object} options
 * @param {"page"|"service-worker"|"p2p"} options.role
 * @param {(repo) => Promise<void>} [options.beforeReady] Runs before the repo is returned
 * (the service worker migrates automerge-repo 2 data here).
 * @returns {Promise<AutomergeRepo.Repo>}
 */
coreRepoModule.createRepo = async ({ role, beforeReady }) => {
	await coreRepoModule.initializeWasm();
	let signer;
	if (role === "service-worker") {
		// A persistent identity, so the service worker keeps its peer ID across restarts.
		try {
			signer = await createWebCryptoSigner();
		} catch (error) {
			console.warn("No persistent WebCrypto signer, using an in-memory identity", error);
		}
	}
	signer ??= createMemorySigner();

	// The service worker answers everyone but only starts syncing documents with the pages it
	// serves, not with sync servers (as with automerge-repo 2's sharePolicy): it holds the
	// documents of every strate, and those must not leak to another strate's sync server.
	const announceTo = new Map(); // peerId -> settable rule
	const ruleFor = (peerId) => {
		if (!announceTo.has(peerId)) announceTo.set(peerId, syncRule({ access: true, announce: false }));
		return announceTo.get(peerId);
	};
	const syncPolicy = role === "service-worker" ? (documentId, peerId) => ruleFor(peerId) : undefined;

	const backend = new SubductionBackend({
		storage: new IndexedDBStorageAdapter(),
		signer,
		...(syncPolicy ? { syncPolicy } : {}),
	});
	const repo = new AutomergeRepo.Repo({ backend });
	backends.set(repo, { backend, announceToPeer: (peerId) => ruleFor(peerId).set(syncAll) });
	if (beforeReady) await beforeReady(repo);
	return repo;
};

/**
 * Connects another Subduction transport (e.g. a WebRTC data channel) to the repo. One side
 * connects, the other accepts. Resolves to the remote peer ID.
 */
coreRepoModule.connectTransport = (repo, transport, { accept = false, serviceName }) => {
	const { backend, announceToPeer } = backends.get(repo);
	const connecting = accept
		? backend.acceptConnection(transport, { serviceName })
		: backend.addConnection(transport, { serviceName });
	return connecting.then((peerId) => {
		announceToPeer(peerId);
		return peerId;
	});
};

/** The repo's backend peer ID (hex verifying key). */
coreRepoModule.peerIdOf = (repo) => backends.get(repo).backend.peerId;

/**
 * Page side of the page <-> service worker channel. Connects over a MessageChannel and keeps
 * the connection alive: browsers stop idle service workers, after which the port silently goes
 * dead. A heartbeat keeps the service worker running while the page is open and detects a
 * restart (new boot ID), upon which the page reconnects.
 * @returns {Promise<boolean>} false if no service worker controls the page.
 */
coreRepoModule.connectToServiceWorker = async (repo, { timeout = DEFAULT_CONNECT_TIMEOUT, relay = false } = {}) => {
	if (!navigator.serviceWorker.controller) return false;
	const { backend } = backends.get(repo);
	let bootId;

	// A node only forwards lookups over connections it opened itself (MIGRATION.md §4.5). The page
	// opens one, so its lookups reach the service worker; with `relay`, the service worker opens a
	// second one too, so its lookups reach the page (the P2P page passes them on to other devices).
	const open = (workerOpens) => {
		const channel = new MessageChannel();
		const transport = new messagePortTransport.MessagePortTransport(channel.port1);
		navigator.serviceWorker.controller.postMessage({ type: "INIT_PORT", repoId: repo.id, workerOpens }, [channel.port2]);
		return workerOpens
			? backend.acceptConnection(transport, { serviceName: SERVICE_WORKER })
			: backend.addConnection(transport, { serviceName: SERVICE_WORKER });
	};

	const connect = async () => {
		let timer;
		try {
			await Promise.race([
				Promise.all([open(false), ...(relay ? [open(true)] : [])]),
				new Promise((_, reject) => {
					timer = setTimeout(() => reject(new Error("Service worker did not accept the connection")), timeout);
				}),
			]);
		} finally {
			clearTimeout(timer);
		}
	};

	navigator.serviceWorker.addEventListener("message", (event) => {
		if (event.data?.type !== "HEARTBEAT") return;
		if (bootId && event.data.bootId !== bootId) {
			console.log("Service worker restarted, reconnecting");
			connect().catch((error) => console.error("Reconnecting to the service worker failed", error));
		}
		bootId = event.data.bootId;
	});
	const beat = () => navigator.serviceWorker.controller?.postMessage({ type: "HEARTBEAT", repoId: repo.id });
	setInterval(beat, HEARTBEAT_INTERVAL);
	// A new controller (service worker update) also needs a new connection.
	navigator.serviceWorker.addEventListener("controllerchange", () => {
		bootId = undefined;
		connect().catch((error) => console.error("Connecting to the new service worker failed", error));
	});

	await connect();
	beat();
	return true;
};

/**
 * Service worker side of the page <-> service worker channel: handles INIT_PORT and HEARTBEAT
 * messages. Returns true if the message was one of these.
 */
coreRepoModule.createServiceWorkerChannel = (repoPromise) => {
	const bootId = crypto.randomUUID();
	const pages = new Map(); // repoId -> { transport, lastSeen }

	setInterval(() => {
		const now = Date.now();
		for (const [repoId, page] of pages) {
			if (now - page.lastSeen > PAGE_CONNECTION_TIMEOUT) {
				pages.delete(repoId);
				page.transport.disconnect();
			}
		}
	}, PAGE_CONNECTION_TIMEOUT / 2);

	return {
		handleMessage(event) {
			const { type, repoId, workerOpens } = event.data ?? {};
			if (type === "INIT_PORT") {
				const transport = new messagePortTransport.MessagePortTransport(event.ports[0]);
				const key = workerOpens ? `${repoId}:relay` : repoId;
				pages.get(key)?.transport.disconnect();
				pages.set(key, { transport, lastSeen: Date.now() });
				event.waitUntil?.((async () => {
					const repo = await repoPromise;
					const { backend, announceToPeer } = backends.get(repo);
					const peerId = workerOpens
						? await backend.addConnection(transport, { serviceName: SERVICE_WORKER })
						: await backend.acceptConnection(transport, { serviceName: SERVICE_WORKER });
					announceToPeer(peerId);
				})().catch((error) => console.error("Accepting a page connection failed", error)));
				return true;
			}
			if (type === "HEARTBEAT") {
				for (const key of [repoId, `${repoId}:relay`]) {
					const page = pages.get(key);
					if (page) page.lastSeen = Date.now();
				}
				event.source?.postMessage({ type: "HEARTBEAT", bootId });
				return true;
			}
			return false;
		},
	};
};

/**
 * Manages a repo's sync server connections. The Subduction backend only takes network adapters
 * at construction, so adapters are started and stopped here.
 * @param {AutomergeRepo.Repo|Promise<AutomergeRepo.Repo>} repo
 * @param {object} [options]
 * @param {Function} [options.onStatus] Called with (uri, status) when a server's connection
 *   status changes: 'idle', 'connecting', 'connected', 'disconnected' or 'closed' (removed).
 */
coreRepoModule.createSyncServers = (repo, { connectTimeout = DEFAULT_CONNECT_TIMEOUT, onStatus } = {}) => {
	const servers = new Map(); // uri -> { adapter, connected: Promise<boolean> }

	return {
		/**
		 * Connects to a sync server (once per URI). Resolves to true when the server is connected,
		 * or false after `connectTimeout`; the adapter keeps retrying in the background, so an
		 * unreachable server never blocks loading.
		 */
		add(uri) {
			if (!servers.has(uri)) {
				const adapter = new WebSocketNetworkAdapter(uri, { connectTimeoutMilliseconds: connectTimeout });
				if (onStatus) adapter.subscribe((status) => onStatus(uri, status));
				const connected = (async () => {
					const { backend } = backends.get(await repo);
					// start() settles after the first attempt; retries continue regardless.
					adapter.start((transport, audience) => backend.addConnection(transport, audience)).catch(() => {});
					let timer;
					const result = await Promise.race([
						adapter.connected().then(() => true, () => false),
						new Promise((resolve) => {
							timer = setTimeout(() => resolve(false), connectTimeout);
						}),
					]);
					clearTimeout(timer);
					if (!result) console.warn(`Sync server ${uri} not connected after ${connectTimeout}ms, still retrying`);
					return result;
				})();
				servers.set(uri, { adapter, connected });
			}
			return servers.get(uri).connected;
		},

		/** Disconnects from a sync server and stops retrying. */
		remove(uri) {
			const server = servers.get(uri);
			if (!server) return false;
			servers.delete(uri);
			server.adapter.stop().catch((error) => console.error(`Disconnecting from ${uri} failed`, error));
			return true;
		},

		has(uri) {
			return servers.has(uri);
		},

		/** The connection status of a server (see onStatus), or undefined if not added. */
		status(uri) {
			return servers.get(uri)?.adapter.status;
		},

		list() {
			return [...servers.keys()];
		},
	};
};

export const coreRepo = coreRepoModule;
