'use strict';

// Spike page: a "tab" connected to the spike service worker. Everything is exposed on
// window.spike so experiments can be driven from DevTools or browser automation.
//
// Query parameters:
//   storage=memory|idb   memory = Option A (SW owns IndexedDB), idb = Option D (shared database)
//   heartbeat=<ms>       heartbeat interval to the SW, 0 disables it (default 2000)

import { Repo } from '@automerge/automerge-repo/slim';
import { SubductionBackend } from '@automerge/automerge-repo-subduction';
import { DummySubductionStorageAdapter } from '@automerge/automerge-repo-subduction/helpers/DummySubductionStorageAdapter.js';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-subduction-storage-indexeddb';
import { initializeWasm } from './wasm.js';
import { MessagePortTransport } from '../messagePortTransport.js';

const SERVICE_NAME = 'mywebstrates-sw';
const params = new URLSearchParams(location.search);
const storageMode = params.get('storage') ?? 'memory';
const heartbeatMs = Number(params.get('heartbeat') ?? 2000);
const started = performance.now();
const log = [];
const record = (message, extra) => {
	const entry = { t: Math.round(performance.now() - started), message, ...extra };
	log.push(entry);
	console.log('[spike-page]', message, extra ?? '');
	document.querySelector('#log').textContent += `${entry.t}ms ${message} ${extra ? JSON.stringify(extra) : ''}\n`;
};

const swMessages = new EventTarget();
navigator.serviceWorker.addEventListener('message', (event) => {
	swMessages.dispatchEvent(Object.assign(new Event(event.data.type), { data: event.data }));
});
const askSw = (message, timeout = 5000) =>
	new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`SW did not answer ${message.type}`)), timeout);
		swMessages.addEventListener(
			message.type,
			(event) => {
				clearTimeout(timer);
				resolve(event.data);
			},
			{ once: true }
		);
		navigator.serviceWorker.controller.postMessage(message);
	});

async function controller() {
	await navigator.serviceWorker.register('/sw.js', { type: 'module', scope: '/' });
	if (navigator.serviceWorker.controller) return navigator.serviceWorker.controller;
	await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
	return navigator.serviceWorker.controller;
}

let transport;
let swPeerId;
let lastBootId;
let reconnects = 0;

async function connect(backend) {
	const channel = new MessageChannel();
	transport = new MessagePortTransport(channel.port1);
	navigator.serviceWorker.controller.postMessage({ type: 'INIT_PORT' }, [channel.port2]);
	swPeerId = await backend.addConnection(transport, { serviceName: SERVICE_NAME });
	record('connected to SW', { swPeerId });
}

/** Resolves once the SW has reported the handle's current heads (see spike/test/helpers.js). */
function whenSyncedWithSw(handle, timeout = 5000) {
	const synced = () => {
		const remote = handle.getSyncInfo(swPeerId)?.lastHeads;
		const local = handle.heads();
		return !!remote && local.length === remote.length && local.every((h) => remote.includes(h));
	};
	if (synced()) return Promise.resolve();
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			handle.off('remote-heads', check);
			reject(new Error('whenSyncedWithSw: timed out'));
		}, timeout);
		const check = () => {
			if (!synced()) return;
			clearTimeout(timer);
			handle.off('remote-heads', check);
			resolve();
		};
		handle.on('remote-heads', check);
	});
}

try {
	await controller();
	const wasm = await initializeWasm();
	record('wasm initialised', wasm);
	const storage = storageMode === 'idb' ? new IndexedDBStorageAdapter() : new DummySubductionStorageAdapter();
	const backend = new SubductionBackend({ storage });
	const repo = new Repo({ backend });
	record('backend ready', { storageMode, peerId: backend.peerId, repoId: repo.id });
	await connect(backend);

	if (heartbeatMs > 0) {
		setInterval(async () => {
			try {
				const beat = await askSw({ type: 'HEARTBEAT' }, 3000);
				if (lastBootId && beat.bootId !== lastBootId) {
					record('SW restarted, reconnecting', { from: lastBootId, to: beat.bootId });
					reconnects++;
					await connect(backend);
				}
				lastBootId = beat.bootId;
			} catch (error) {
				record('heartbeat failed', { error: String(error) });
			}
		}, heartbeatMs);
	}

	window.spike = {
		repo,
		backend,
		log,
		storageMode,
		get swPeerId() {
			return swPeerId;
		},
		get reconnects() {
			return reconnects;
		},
		connect: () => connect(backend),
		askSw,
		whenSyncedWithSw,
		heartbeat: () => askSw({ type: 'HEARTBEAT' }),
		swHasDoc: (url) => askSw({ type: 'HAS_DOC', url }),
	};
	document.querySelector('#status').textContent = 'ready';
} catch (error) {
	record('failed', { error: String(error), stack: error?.stack });
	document.querySelector('#status').textContent = 'failed';
}
