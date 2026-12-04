'use strict';

// MIGRATION.md §4.4 and §4.6: federation against real Subduction servers.
//
// Needs two subduction_cli servers (matching @automerge/subduction 0.27.0 => CLI 0.22.0):
//   subduction server --socket 127.0.0.1:8081 --service-name localhost:8081 --data-dir a --key-file key-a
//   subduction server --socket 127.0.0.1:8082 --service-name localhost:8082 --data-dir b --key-file key-b
// Override with SUBDUCTION_SERVER_A / SUBDUCTION_SERVER_B. Skipped when they are not reachable.

import { afterEach, describe, expect, test } from 'vitest';
import net from 'node:net';
import { binaryToDocumentId } from '@automerge/automerge-repo';
import { linkPeers, makePeer, shutdown, waitFor } from './helpers.js';
import { createSyncServers } from '../syncServers.js';

const SERVER_A = process.env.SUBDUCTION_SERVER_A ?? 'ws://localhost:8081';
const SERVER_B = process.env.SUBDUCTION_SERVER_B ?? 'ws://localhost:8082';

const reachable = (uri) =>
	new Promise((resolve) => {
		const { hostname, port } = new URL(uri);
		const socket = net.connect({ host: hostname, port: Number(port) });
		socket.setTimeout(500);
		socket.once('connect', () => (socket.end(), resolve(true)));
		socket.once('error', () => resolve(false));
		socket.once('timeout', () => (socket.destroy(), resolve(false)));
	});
const serversUp = (await reachable(SERVER_A)) && (await reachable(SERVER_B));

const clients = [];
/** A client (a browser's service worker, in the app) with a dynamic set of sync servers. */
function client() {
	const peer = makePeer();
	const servers = createSyncServers(peer.backend, { connectTimeout: 3000 });
	const c = { ...peer, servers };
	clients.push(c);
	return c;
}

afterEach(async () => {
	for (const c of clients.splice(0)) {
		await c.servers.removeAll();
		await shutdown(c);
	}
});

/** Finds a document, retrying while the server may still be receiving it. */
async function findEventually(c, url, timeout = 5000) {
	let lastError;
	const start = Date.now();
	while (Date.now() - start < timeout) {
		try {
			return await c.repo.find(url);
		} catch (error) {
			lastError = error;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
	throw lastError;
}

describe.skipIf(!serversUp)('federation with real Subduction servers', () => {
	test('a sync server can be added at runtime and reports its peer ID (§4.4)', async () => {
		const x = client();
		const peerId = await x.servers.add(SERVER_A);
		expect(peerId).toMatch(/^[0-9a-f]{64}$/);
		expect(x.servers.status(SERVER_A)).toBe('connected');
		expect(x.servers.list()).toEqual([SERVER_A]);
	});

	test('a document created by one client is loaded by another through the server (/s/{id}@{host})', async () => {
		const x = client();
		const y = client();
		await x.servers.add(SERVER_A);
		await y.servers.add(SERVER_A);
		const handle = await x.repo.create({ strate: 'hello from x' });
		const found = await findEventually(y, handle.url);
		expect(found.doc()).toEqual({ strate: 'hello from x' });
	});

	test('live edits flow both ways through the server', async () => {
		const x = client();
		const y = client();
		await x.servers.add(SERVER_A);
		await y.servers.add(SERVER_A);
		const hx = await x.repo.create({ n: 0 });
		const hy = await findEventually(y, hx.url);
		await hx.change((d) => (d.n = 1));
		await waitFor(() => hy.doc().n === 1);
		await hy.change((d) => (d.fromY = true));
		await waitFor(() => hx.doc().fromY);
	});

	test('the server stores documents: found after the creating client is gone', async () => {
		const x = client();
		await x.servers.add(SERVER_A);
		const handle = await x.repo.create({ persisted: 'on server' });
		await x.repo.flush();
		// Give the push a moment, then take x offline entirely.
		await new Promise((resolve) => setTimeout(resolve, 500));
		await x.servers.removeAll();
		await shutdown(x);
		clients.splice(clients.indexOf(x), 1);

		const y = client();
		await y.servers.add(SERVER_A);
		const found = await y.repo.find(handle.url);
		expect(found.doc()).toEqual({ persisted: 'on server' });
	});

	test('federation: a client on servers A and B makes a document available on both', async () => {
		const x = client();
		const onlyA = client();
		const onlyB = client();
		await x.servers.add(SERVER_A);
		await x.servers.add(SERVER_B);
		await onlyA.servers.add(SERVER_A);
		await onlyB.servers.add(SERVER_B);

		const hx = await x.repo.create({ federated: true });
		const ha = await findEventually(onlyA, hx.url);
		const hb = await findEventually(onlyB, hx.url);
		expect(ha.doc()).toEqual({ federated: true });
		expect(hb.doc()).toEqual({ federated: true });

		// While x is online it bridges the servers: an edit via B reaches the client on A.
		await hb.change((d) => (d.viaB = true));
		await waitFor(() => ha.doc().viaB);
	});

	test('servers do not sync with each other: without a bridging client, an edit via B does not reach A', async () => {
		const x = client();
		await x.servers.add(SERVER_A);
		await x.servers.add(SERVER_B);
		const hx = await x.repo.create({ v: 1 });
		const onlyA = client();
		const onlyB = client();
		await onlyA.servers.add(SERVER_A);
		await onlyB.servers.add(SERVER_B);
		const ha = await findEventually(onlyA, hx.url);
		const hb = await findEventually(onlyB, hx.url);

		await x.servers.removeAll(); // the bridging client goes offline
		await hb.change((d) => (d.v = 2));
		await new Promise((resolve) => setTimeout(resolve, 1500));
		expect(ha.doc().v).toBe(1);
	});

	test('removing a sync server stops syncing with it (fixes removeSyncServer never disconnecting)', async () => {
		const x = client();
		const y = client();
		await x.servers.add(SERVER_A);
		await y.servers.add(SERVER_A);
		const hx = await x.repo.create({ v: 1 });
		const hy = await findEventually(y, hx.url);

		await x.servers.remove(SERVER_A);
		expect(x.servers.list()).toEqual([]);
		await hx.change((d) => (d.v = 2));
		await new Promise((resolve) => setTimeout(resolve, 1500));
		expect(hy.doc().v).toBe(1);

		// Adding it back syncs the edit made while disconnected.
		await x.servers.add(SERVER_A);
		await waitFor(() => hy.doc().v === 2);
	});

	test('ephemeral messages travel between clients through the server (peer list, signaling)', async () => {
		const x = client();
		const y = client();
		await x.servers.add(SERVER_A);
		await y.servers.add(SERVER_A);
		const hx = await x.repo.create({});
		const hy = await findEventually(y, hx.url);
		const received = [];
		hy.on('ephemeral-message', (event) => received.push(event));
		await new Promise((resolve) => setTimeout(resolve, 300));
		hx.broadcast({ wa: 'ping', body: 'client-x', uuid: 'e1' });
		await waitFor(() => received.length > 0);
		expect(received[0].message.body).toBe('client-x');
		expect(received[0].originId).toBe(x.repo.id);
	});

	test('app topology: tab -> service worker -> server; the SW forwards the lookup', async () => {
		const elsewhere = client(); // another device that created the strate
		await elsewhere.servers.add(SERVER_A);
		const remote = await elsewhere.repo.create({ data: 'remote strate' });
		await new Promise((resolve) => setTimeout(resolve, 500));

		const sw = client();
		await sw.servers.add(SERVER_A);
		const tab = makePeer();
		clients.push({ ...tab, servers: { removeAll: async () => {} } });
		await linkPeers(tab, sw);

		// The tab is only connected to the SW, which has never opened the document: the SW
		// forwards the lookup to its server.
		const inTab = await tab.repo.find(remote.url);
		expect(inTab.doc()).toEqual({ data: 'remote strate' });
		// Live edits from the other device reach the tab through the SW.
		await remote.change((d) => (d.live = true));
		await waitFor(() => inTab.doc().live);
	});

	test('an unreachable server does not block local work, and add() rejects after the timeout', async () => {
		const x = client();
		const deadServer = 'ws://localhost:8099';
		const t0 = Date.now();
		await expect(x.servers.add(deadServer)).rejects.toThrow(/Could not connect/);
		expect(Date.now() - t0).toBeLessThan(4500);
		const handle = await x.repo.create({ offline: true });
		expect(handle.doc()).toEqual({ offline: true });
	});

	test('find() of an unknown document with a server connected rejects instead of hanging', async () => {
		const x = client();
		await x.servers.add(SERVER_A);
		const missing = binaryToDocumentId(crypto.getRandomValues(new Uint8Array(16)));
		const t0 = Date.now();
		await expect(x.repo.find(`automerge:${missing}`)).rejects.toThrow(/unavailable/);
		expect(Date.now() - t0).toBeLessThan(10000);
	});
});
