'use strict';

// The one place that knows how Automerge repos are set up: WASM initialisation, storage,
// the tab <-> service worker channel and sync server connections. Used by the page (index.js),
// the service worker and the P2P setup page. See MIGRATION.md: the automerge-repo 3 migration
// replaces the internals of this module.

import { automergeWasmBase64 } from "@automerge/automerge/automerge.wasm.base64";
import * as AutomergeRepo from "@automerge/automerge-repo/slim";
import { IndexedDBStorageAdapter } from "@automerge/automerge-repo-storage-indexeddb";
import { BrowserWebSocketClientAdapter } from "@automerge/automerge-repo-network-websocket";
import { MessageChannelNetworkAdapter } from "@automerge/automerge-repo-network-messagechannel";

const coreRepoModule = {};

const DEFAULT_CONNECT_TIMEOUT = 10000;

/** The automerge-repo namespace (Repo, NetworkAdapter, Automerge, ...). */
coreRepoModule.AutomergeRepo = AutomergeRepo;

const writeErrorListeners = new Set();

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
 * Always returns a Promise: automerge-repo 3's change() is asynchronous and can fail after it
 * returns (e.g. on a storage error), while 2's is synchronous. Failures are reported to the
 * write-error listeners. A synchronous failure is rethrown, as before; an asynchronous one
 * rejects the returned promise, which is marked handled so fire-and-forget callers do not
 * cause unhandled rejections.
 * @param {DocHandle} handle
 * @param {(doc) => void} changeFn
 * @param {object} [context] Passed to write-error listeners, e.g. { ops } for DOM edits.
 * @returns {Promise<void>}
 */
coreRepoModule.change = (handle, changeFn, context) => {
	let result;
	try {
		result = handle.change(changeFn);
	} catch (error) {
		reportWriteError(error, handle, context);
		throw error;
	}
	const promise = Promise.resolve(result);
	promise.catch((error) => reportWriteError(error, handle, context));
	return promise;
};

/**
 * Initialises Automerge's WASM and creates a repo stored in IndexedDB.
 * @param {object} options
 * @param {string} options.peerIdPrefix Prefix of the random peer ID, e.g. "service-worker". Other
 * peers' share policies match on it.
 * @param {(peerId: string) => Promise<boolean>} options.sharePolicy Which peers we announce
 * documents to.
 * @returns {Promise<AutomergeRepo.Repo>}
 */
coreRepoModule.createRepo = async ({ peerIdPrefix, sharePolicy }) => {
	await AutomergeRepo.initializeBase64Wasm(automergeWasmBase64);
	return new AutomergeRepo.Repo({
		storage: new IndexedDBStorageAdapter(),
		network: [],
		peerId: `${peerIdPrefix}-${Math.round(Math.random() * 1000000)}`,
		sharePolicy,
	});
};

/**
 * Page side of the tab <-> service worker channel: sends one end of a MessageChannel to the
 * controlling service worker and syncs the repo over the other.
 * @returns {boolean} false if no service worker controls the page.
 */
coreRepoModule.connectToServiceWorker = (repo) => {
	if (!navigator.serviceWorker.controller) return false;
	const messageChannel = new MessageChannel();
	repo.networkSubsystem.addNetworkAdapter(new MessageChannelNetworkAdapter(messageChannel.port1));
	navigator.serviceWorker.controller.postMessage({ type: "INIT_PORT" }, [messageChannel.port2]);
	return true;
};

/** Service worker side of the tab <-> service worker channel (the INIT_PORT message). */
coreRepoModule.acceptClientPort = (repo, port) => {
	repo.networkSubsystem.addNetworkAdapter(new MessageChannelNetworkAdapter(port, { useWeakRef: true }));
};

/**
 * Manages a repo's sync server connections.
 * @param {AutomergeRepo.Repo|Promise<AutomergeRepo.Repo>} repo
 */
coreRepoModule.createSyncServers = (repo, { connectTimeout = DEFAULT_CONNECT_TIMEOUT } = {}) => {
	const servers = new Map(); // uri -> Promise<boolean> (connected)

	return {
		/**
		 * Connects to a sync server (once per URI). Resolves to true when the server is connected,
		 * or false after `connectTimeout`; the adapter keeps retrying in the background, so an
		 * unreachable server never blocks loading.
		 */
		add(uri) {
			if (!servers.has(uri)) {
				servers.set(uri, (async () => {
					const adapter = new BrowserWebSocketClientAdapter(uri);
					const connected = new Promise((resolve) => adapter.once("peer-candidate", () => resolve(true)));
					(await repo).networkSubsystem.addNetworkAdapter(adapter);
					let timer;
					const timedOut = new Promise((resolve) => {
						timer = setTimeout(() => resolve(false), connectTimeout);
					});
					const result = await Promise.race([connected, timedOut]);
					clearTimeout(timer);
					if (!result) console.warn(`Sync server ${uri} not connected after ${connectTimeout}ms, still retrying`);
					return result;
				})());
			}
			return servers.get(uri);
		},

		/**
		 * Forgets a sync server. automerge-repo 2 has no way to remove a network adapter, so the
		 * connection itself stays open until the page or service worker is closed.
		 */
		remove(uri) {
			return servers.delete(uri);
		},

		has(uri) {
			return servers.has(uri);
		},

		list() {
			return [...servers.keys()];
		},
	};
};

export const coreRepo = coreRepoModule;
