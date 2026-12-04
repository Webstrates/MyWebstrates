'use strict';

import '@automerge/subduction'; // initializes Subduction's WASM (node entry)
import { Repo } from '@automerge/automerge-repo';
import { SubductionBackend } from '@automerge/automerge-repo-subduction';
import { DummySubductionStorageAdapter } from '@automerge/automerge-repo-subduction/helpers/DummySubductionStorageAdapter.js';
import { MessagePortTransport } from '../messagePortTransport.js';

export { MessagePortTransport };

/** A Repo on a Subduction backend with in-memory (or the given) storage. */
export function makePeer({ storage, ...options } = {}) {
	const backend = new SubductionBackend({
		storage: storage ?? new DummySubductionStorageAdapter(),
		...options,
	});
	const repo = new Repo({ backend });
	return { repo, backend };
}

/**
 * Connects two peers over a MessageChannel, like a tab (connecting) and the service worker
 * (accepting). Resolves to the transports and the peer IDs each side saw.
 */
export async function linkPeers(connecting, accepting, serviceName = 'mywebstrates-sw') {
	const { port1, port2 } = new MessageChannel();
	const connectingTransport = new MessagePortTransport(port1);
	const acceptingTransport = new MessagePortTransport(port2);
	const [acceptingPeerId, connectingPeerId] = await Promise.all([
		connecting.backend.addConnection(connectingTransport, { serviceName }),
		accepting.backend.acceptConnection(acceptingTransport, { serviceName }),
	]);
	return { connectingTransport, acceptingTransport, acceptingPeerId, connectingPeerId };
}

/**
 * Resolves once `peerId` has reported the handle's current heads. `create()` and `change()`
 * resolve when data is stored locally, not when it has reached the peer; use this before
 * another context (a new tab via window.open, a page about to unload) depends on the peer.
 */
export function whenSyncedWith(handle, peerId, { timeout = 5000 } = {}) {
	const synced = () => {
		const remote = handle.getSyncInfo(peerId)?.lastHeads;
		if (!remote) return false;
		const local = handle.heads();
		return local.length === remote.length && local.every((head) => remote.includes(head));
	};
	if (synced()) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			handle.off('remote-heads', onRemoteHeads);
			reject(new Error(`whenSyncedWith: ${peerId} did not sync within ${timeout}ms`));
		}, timeout);
		const onRemoteHeads = () => {
			if (!synced()) return;
			clearTimeout(timer);
			handle.off('remote-heads', onRemoteHeads);
			resolve();
		};
		handle.on('remote-heads', onRemoteHeads);
	});
}

/** Polls `predicate` until it returns truthy or the timeout expires. */
export async function waitFor(predicate, { timeout = 5000, interval = 20 } = {}) {
	const start = Date.now();
	for (;;) {
		const value = await predicate();
		if (value) return value;
		if (Date.now() - start > timeout) throw new Error('waitFor: timed out');
		await new Promise((resolve) => setTimeout(resolve, interval));
	}
}

export async function shutdown(...peers) {
	await Promise.all(peers.map((peer) => peer.repo.shutdown()));
}
