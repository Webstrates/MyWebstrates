'use strict';

// MIGRATION.md §3.4, §4.3, §4.5: tabs <-> service worker over a MessagePort transport.

import { afterEach, expect, test } from 'vitest';
import { linkPeers, makePeer, shutdown, waitFor, whenSyncedWith } from './helpers.js';

const peers = [];
const peer = (options) => {
	const p = makePeer(options);
	peers.push(p);
	return p;
};

afterEach(async () => {
	await shutdown(...peers.splice(0));
});

/** Two tabs, each connected only to the "service worker". */
async function tabsAndServiceWorker() {
	const sw = peer();
	const tabA = peer();
	const tabB = peer();
	const linkA = await linkPeers(tabA, sw);
	const linkB = await linkPeers(tabB, sw);
	return { sw, tabA, tabB, linkA, linkB };
}

test('connections can be added after backend construction and report peer IDs (§4.3)', async () => {
	const sw = peer();
	const tab = peer();
	const { acceptingPeerId, connectingPeerId } = await linkPeers(tab, sw);
	expect(acceptingPeerId).toBe(sw.backend.peerId);
	expect(connectingPeerId).toBe(tab.backend.peerId);
	expect(tab.backend.peerId).toMatch(/^[0-9a-f]+$/);
});

test('a document created in a tab is found in the service worker, and edits flow both ways', async () => {
	const sw = peer();
	const tab = peer();
	await linkPeers(tab, sw);

	const tabHandle = await tab.repo.create({ text: 'hello' });
	const swHandle = await sw.repo.find(tabHandle.url);
	expect(swHandle.doc()).toEqual({ text: 'hello' });

	await swHandle.change((d) => (d.fromSw = true));
	await waitFor(() => tabHandle.doc().fromSw);
	await tabHandle.change((d) => (d.fromTab = true));
	await waitFor(() => swHandle.doc().fromTab);
});

test('create() resolves before the document reaches the service worker, so an immediate lookup from another tab can fail', async () => {
	const { tabA, tabB } = await tabsAndServiceWorker();
	const handleA = await tabA.repo.create({ strate: 'root' });
	// Same race as coreVersioning.js: create a strate, then window.open() it in a new tab.
	await expect(tabB.repo.find(handleA.url)).rejects.toThrow(/unavailable/);
});

test('documents relay through the service worker between tabs once it has them (§4.1-A)', async () => {
	const { sw, tabA, tabB } = await tabsAndServiceWorker();
	const handleA = await tabA.repo.create({ strate: 'root' });
	await whenSyncedWith(handleA, sw.backend.peerId);
	const handleB = await tabB.repo.find(handleA.url);
	expect(handleB.doc()).toEqual({ strate: 'root' });

	await handleB.change((d) => (d.edited = 'B'));
	await waitFor(() => handleA.doc().edited === 'B');
});

test('a document created in the service worker before the tab connects is found by the tab', async () => {
	const sw = peer();
	const swHandle = await sw.repo.create({ early: true });
	const tab = peer();
	await linkPeers(tab, sw);
	const tabHandle = await tab.repo.find(swHandle.url);
	expect(tabHandle.doc()).toEqual({ early: true });
});

test('ephemeral messages reach the other side with senderId = backend peer and originId = repo.id (§3.4)', async () => {
	const sw = peer();
	const tab = peer();
	await linkPeers(tab, sw);
	const tabHandle = await tab.repo.create({});
	const swHandle = await sw.repo.find(tabHandle.url);

	const received = [];
	swHandle.on('ephemeral-message', (event) => received.push(event));
	// Give the subscription a moment to propagate before broadcasting.
	await new Promise((resolve) => setTimeout(resolve, 200));
	tabHandle.broadcast({ wa: 'ping', body: 'client-1', uuid: '1' });

	await waitFor(() => received.length > 0);
	expect(received[0].message).toEqual({ wa: 'ping', body: 'client-1', uuid: '1' });
	expect(received[0].senderId).toBe(tab.backend.peerId);
	expect(received[0].originId).toBe(tab.repo.id);
});

test('ephemeral messages relay through the service worker between tabs (peerHandler/signaling) (§3.4)', async () => {
	const { sw, tabA, tabB } = await tabsAndServiceWorker();
	const handleA = await tabA.repo.create({});
	await whenSyncedWith(handleA, sw.backend.peerId);
	const handleB = await tabB.repo.find(handleA.url);

	const received = [];
	handleB.on('ephemeral-message', (event) => received.push(event));
	await new Promise((resolve) => setTimeout(resolve, 200));
	handleA.broadcast({ wa: 'signal', body: { hi: 1 }, uuid: '2' });

	await waitFor(() => received.length > 0);
	expect(received[0].message.body).toEqual({ hi: 1 });
	expect(received[0].originId).toBe(tabA.repo.id);
});

test('a Repo never receives its own broadcasts', async () => {
	const sw = peer();
	const tab = peer();
	await linkPeers(tab, sw);
	const tabHandle = await tab.repo.create({});
	await sw.repo.find(tabHandle.url);

	const own = [];
	tabHandle.on('ephemeral-message', (event) => own.push(event));
	tabHandle.broadcast({ uuid: '3' });
	await new Promise((resolve) => setTimeout(resolve, 300));
	expect(own).toHaveLength(0);
});

test('disconnecting one side fires onDisconnect on the other side', async () => {
	const sw = peer();
	const tab = peer();
	const { connectingTransport, acceptingTransport } = await linkPeers(tab, sw);
	let disconnected = false;
	acceptingTransport.onDisconnect(() => (disconnected = true));
	await connectingTransport.disconnect();
	await waitFor(() => disconnected);
});

test('a tab can reconnect after the service worker connection is lost (SW restart)', async () => {
	const sw = peer();
	const tab = peer();
	const { connectingTransport } = await linkPeers(tab, sw);
	const tabHandle = await tab.repo.create({ v: 1 });
	const swHandle = await sw.repo.find(tabHandle.url);

	await connectingTransport.disconnect();
	await tabHandle.change((d) => (d.v = 2)); // edit while disconnected
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(swHandle.doc().v).toBe(1);

	await linkPeers(tab, sw);
	await waitFor(() => swHandle.doc().v === 2);
});
