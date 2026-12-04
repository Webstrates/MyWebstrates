'use strict';

// Client presence and signaling (clientManager.js, peerHandler.js, signaling.js), which the
// mounted codestrates use heavily and which run over ephemeral messages (MIGRATION.md §3.4).

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, url, pageA, pageB, idA, idB;

beforeAll(async () => {
	({ env, url, pageA, pageB } = await twoPagesOnNewStrate());
	idA = await pageA.evaluate(() => webstrate.clientId);
	idB = await pageB.evaluate(() => webstrate.clientId);
	for (const page of [pageA, pageB]) {
		await page.evaluate(() => {
			window.__joins = [];
			window.__parts = [];
			window.__signals = [];
			webstrate.on('clientJoin', (clientId) => window.__joins.push(clientId));
			webstrate.on('clientPart', (clientId) => window.__parts.push(clientId));
			webstrate.on('signal', (message, senderId) => window.__signals.push({ message, senderId }));
		});
	}
});

afterAll(async () => {
	await env?.stop();
});

test('each page has its own clientId', () => {
	expect(idA).toBeTruthy();
	expect(idB).toBeTruthy();
	expect(idA).not.toBe(idB);
});

test('pages see each other in webstrate.clients', async () => {
	expect(await waitForFunction(pageA, (id) => webstrate.clients.includes(id), 15000, idB)).toBe(true);
	expect(await waitForFunction(pageB, (id) => webstrate.clients.includes(id), 15000, idA)).toBe(true);
}, 30000);

test('a document-level signal reaches the other page with the sender clientId', async () => {
	await pageB.evaluate(() => webstrate.signal({ hello: 'from B' }));
	expect(await waitForFunction(pageA, () => window.__signals.length > 0, 5000)).toBe(true);
	expect(await pageA.evaluate(() => window.__signals[0])).toEqual({ message: { hello: 'from B' }, senderId: idB });
	// Signals are not echoed to the sender.
	expect(await pageB.evaluate(() => window.__signals.length)).toBe(0);
});

test('an element-level signal reaches the same element on the other page', async () => {
	await pageA.evaluate(() => {
		const div = document.createElement('div');
		div.id = 'signal-target';
		document.body.appendChild(div);
	});
	expect(await waitForFunction(pageB, () => document.getElementById('signal-target'))).toBe(true);
	await pageB.evaluate(() => {
		window.__elementSignals = [];
		document.getElementById('signal-target').webstrate.on('signal', (message, senderId) =>
			window.__elementSignals.push({ message, senderId }));
	});
	await pageA.evaluate(() => document.getElementById('signal-target').webstrate.signal('ping element'));
	expect(await waitForFunction(pageB, () => window.__elementSignals.length > 0, 5000)).toBe(true);
	expect(await pageB.evaluate(() => window.__elementSignals[0])).toEqual({ message: 'ping element', senderId: idA });
});

test('a signal with recipients only reaches those clients', async () => {
	const pageC = await env.openStrate(url, 'C');
	await pageC.evaluate(() => {
		window.__signals = [];
		webstrate.on('signal', (message, senderId) => window.__signals.push({ message, senderId }));
	});
	await pageA.evaluate(() => (window.__signals.length = 0));
	await pageB.evaluate((id) => webstrate.signal('only for A', [id]), idA);
	expect(await waitForFunction(pageA, () => window.__signals.some((s) => s.message === 'only for A'), 5000)).toBe(true);
	expect(await waitForFunction(pageC, () => window.__signals.some((s) => s.message === 'only for A'), 1500)).toBe(false);
	await pageC.close();
});

test('closing a page fires clientPart on the other page', async () => {
	expect(await waitForFunction(pageA, (id) => window.__joins.includes(id) || webstrate.clients.includes(id), 1000, idB)).toBe(true);
	await pageB.close();
	expect(await waitForFunction(pageA, (id) => window.__parts.includes(id), 25000, idB)).toBe(true);
	expect(await pageA.evaluate((id) => webstrate.clients.includes(id), idB)).toBe(false);
}, 40000);
