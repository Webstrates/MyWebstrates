'use strict';

// Spike service worker: owns persistent storage and accepts MessagePort connections from pages
// (MIGRATION.md §4.1, §4.2, §4.3). Driven from page.js; state is exposed on self.spike.

import { Repo } from '@automerge/automerge-repo/slim';
import { SubductionBackend } from '@automerge/automerge-repo-subduction';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-subduction-storage-indexeddb';
import { createWebCryptoSigner, createMemorySigner } from '@automerge/subduction/slim';
import { initializeWasm } from './wasm.js';
import { MessagePortTransport } from '../messagePortTransport.js';
import { createSyncServers } from '../syncServers.js';

const SERVICE_NAME = 'mywebstrates-sw';
const BOOT_ID = crypto.randomUUID();
const BOOT_TIME = Date.now();
const log = [];
const record = (message, extra) => {
	const entry = { t: Date.now() - BOOT_TIME, message, ...extra };
	log.push(entry);
	console.log('[spike-sw]', message, extra ?? '');
};

let connections = 0;
let signerKind;

// No top-level await in module service workers: keep a promise, like service-worker.js does.
const ready = (async () => {
	const wasm = await initializeWasm();
	record('wasm initialised', wasm);
	let signer;
	try {
		signer = await createWebCryptoSigner();
		signerKind = 'webcrypto';
	} catch (error) {
		record('createWebCryptoSigner failed, using memory signer', { error: String(error) });
		signer = createMemorySigner();
		signerKind = 'memory';
	}
	const storage = new IndexedDBStorageAdapter();
	const backend = new SubductionBackend({ storage, signer });
	const repo = new Repo({ backend });
	record('backend ready', { peerId: backend.peerId, signerKind });
	const servers = createSyncServers(backend);
	self.spike = { repo, backend, servers, log, BOOT_ID };
	return { repo, backend, servers };
})();
ready.catch((error) => record('initialisation failed', { error: String(error), stack: error?.stack }));

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
	const { type } = event.data ?? {};
	const reply = (message) => event.source?.postMessage(message);
	if (type === 'INIT_PORT') {
		const transport = new MessagePortTransport(event.ports[0]);
		event.waitUntil(
			ready.then(async ({ backend }) => {
				const peerId = await backend.acceptConnection(transport, { serviceName: SERVICE_NAME });
				connections++;
				transport.onDisconnect(() => connections--);
				record('accepted connection', { peerId });
			})
		);
	} else if (type === 'HEARTBEAT') {
		event.waitUntil(
			ready.then(({ backend }) =>
				reply({ type: 'HEARTBEAT', bootId: BOOT_ID, bootTime: BOOT_TIME, peerId: backend.peerId, signerKind, connections })
			)
		);
	} else if (type === 'ADD_SERVER' || type === 'REMOVE_SERVER') {
		// Federation (MIGRATION.md §4.4), like the FEDERATE message in service-worker.js.
		event.waitUntil(
			ready.then(async ({ servers }) => {
				try {
					if (type === 'ADD_SERVER') await servers.add(event.data.uri);
					else await servers.remove(event.data.uri);
					reply({ type, uri: event.data.uri, servers: servers.list(), status: servers.status(event.data.uri) ?? 'removed' });
				} catch (error) {
					reply({ type, uri: event.data.uri, error: String(error) });
				}
			})
		);
	} else if (type === 'LOG') {
		reply({ type: 'LOG', log });
	} else if (type === 'HAS_DOC') {
		// Does the SW have this document in storage? (find() from the SW side)
		event.waitUntil(
			ready.then(async ({ repo }) => {
				try {
					const handle = await repo.find(event.data.url);
					reply({ type: 'HAS_DOC', url: event.data.url, doc: handle.doc(), heads: handle.heads() });
				} catch (error) {
					reply({ type: 'HAS_DOC', url: event.data.url, error: String(error) });
				}
			})
		);
	}
});
