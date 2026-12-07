'use strict';

// Connection events per sync server (report.md §4.2): connect, disconnect and reconnect, with the
// server's URI, as the server goes away and comes back; webstrate.getSyncServerStatus().
// Needs SUBDUCTION_BIN (see federation.test.js); skipped without it.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SAFARI, startEnvironment, waitForFunction } from './harness.js';
import { hasSyncServer, startSyncServer } from './syncServer.js';

describe.skipIf(!hasSyncServer || SAFARI)('connection events', () => {
	let server, env, page;

	beforeAll(async () => {
		server = await startSyncServer();
		env = await startEnvironment();
		await env.installServiceWorker();
		page = await env.openStrate(await env.newStrate(), 'page');
		await page.evaluate(() => {
			window.__events = [];
			for (const name of ['connect', 'disconnect', 'reconnect']) {
				webstrate.on(name, (uri) => window.__events.push([name, uri]));
			}
		});
	}, 120000);

	afterAll(async () => {
		await env?.stop();
		await server?.remove();
	});

	const events = () => page.evaluate(() => window.__events.map(([name]) => name));

	test('connect when a sync server is added and connects', async () => {
		await page.evaluate((h) => webstrate.addSyncServer(h), server.host);
		expect(await waitForFunction(page, () => window.__events.length === 1, 15000)).toBe(true);
		expect(await page.evaluate(() => window.__events[0])).toEqual(['connect', `ws://${server.host}`]);
		expect(await page.evaluate(() => webstrate.getSyncServerStatus())).toEqual({ [server.host]: 'connected' });
	}, 30000);

	test('disconnect when the server goes away, reconnect when it is back', async () => {
		await server.stop();
		expect(await waitForFunction(page, () => window.__events.length === 2, 15000)).toBe(true);
		expect(await events()).toEqual(['connect', 'disconnect']);
		expect(await page.evaluate(() => webstrate.getSyncServerStatus())).not.toEqual({ [server.host]: 'connected' });
		await server.restart();
		// The adapter retries with backoff.
		expect(await waitForFunction(page, () => window.__events.length === 3, 40000)).toBe(true);
		expect(await events()).toEqual(['connect', 'disconnect', 'reconnect']);
		expect(await page.evaluate(() => webstrate.getSyncServerStatus())).toEqual({ [server.host]: 'connected' });
	}, 90000);

	test('disconnect when the server is removed', async () => {
		await page.evaluate((h) => webstrate.removeSyncServer(h), server.host);
		expect(await waitForFunction(page, () => window.__events.length === 4, 10000)).toBe(true);
		expect(await events()).toEqual(['connect', 'disconnect', 'reconnect', 'disconnect']);
		expect(await page.evaluate(() => webstrate.getSyncServerStatus())).toEqual({});
	}, 30000);
});
