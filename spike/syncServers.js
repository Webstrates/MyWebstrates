'use strict';

// Prototype of the dynamic sync server handling in coreFederation.js / service-worker.js
// (MIGRATION.md §4.4). SubductionBackend only takes network adapters at construction, but
// federation adds and removes servers at runtime, so we start and stop adapters ourselves.

import { WebSocketNetworkAdapter } from '@automerge/automerge-repo-subduction-network-websocket';

const DEFAULT_CONNECT_TIMEOUT = 5000;

/**
 * @param {import('@automerge/automerge-repo-subduction').SubductionBackend} backend
 * @param {{ connectTimeout?: number, retry?: object|false }} [options]
 */
export function createSyncServers(backend, { connectTimeout = DEFAULT_CONNECT_TIMEOUT, retry } = {}) {
	const adapters = new Map(); // uri -> { adapter, started }
	const peerIds = new Map(); // uri -> server peer ID (from the authenticated handshake)

	return {
		/**
		 * Connects to a sync server. Resolves when connected, rejects after `connectTimeout`
		 * (the adapter keeps retrying in the background, so offline use never blocks).
		 */
		async add(uri) {
			if (!adapters.has(uri)) {
				const adapter = new WebSocketNetworkAdapter(uri, {
					connectTimeoutMilliseconds: connectTimeout,
					...(retry !== undefined ? { retry } : {}),
				});
				const started = adapter.start(async (transport, audience) => {
					const peerId = await backend.addConnection(transport, audience);
					peerIds.set(uri, peerId);
					return peerId;
				});
				// start() rejects if the first attempt fails; retries continue regardless.
				started.catch(() => {});
				adapters.set(uri, { adapter, started });
			}
			const { adapter } = adapters.get(uri);
			let timer;
			try {
				await Promise.race([
					adapter.connected(),
					new Promise((_, reject) => {
						timer = setTimeout(() => reject(new Error(`Could not connect to ${uri} within ${connectTimeout}ms`)), connectTimeout);
					}),
				]);
			} finally {
				clearTimeout(timer);
			}
			return peerIds.get(uri);
		},

		/** Disconnects from a sync server and stops retrying. */
		async remove(uri) {
			const entry = adapters.get(uri);
			if (!entry) return;
			adapters.delete(uri);
			peerIds.delete(uri);
			await entry.adapter.stop();
		},

		list() {
			return [...adapters.keys()];
		},

		status(uri) {
			return adapters.get(uri)?.adapter.status;
		},

		peerId(uri) {
			return peerIds.get(uri);
		},

		async removeAll() {
			await Promise.all([...adapters.keys()].map((uri) => this.remove(uri)));
		},
	};
}
