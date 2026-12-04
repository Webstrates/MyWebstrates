'use strict';

// Covers the entry points that set up repos through webstrates/coreRepo.js and the sync server
// handling in coreFederation.js. Not ported from Webstrates.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let env, pageA;

beforeAll(async () => {
	({ env, pageA } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

test('the P2P setup page creates a repo connected to the service worker', async () => {
	const page = await env.newPage('p2p');
	await page.goto(`${env.origin}/p2p`, { waitUntil: 'networkidle0' });
	expect(await waitForFunction(page, () => window.repo && window.repo.id, 10000)).toBe(true);
	expect(await page.evaluate(() => window.repo.id)).toMatch(UUID);
	expect(env.pageErrors.filter((e) => e.label === 'p2p')).toEqual([]);
	await page.close();
});

test('the clientId is the page repo id (unique per page)', async () => {
	const { clientId, repoId } = await pageA.evaluate(() => ({ clientId: webstrate.clientId, repoId: automerge.repo.id }));
	expect(clientId).toMatch(UUID);
	expect(clientId).toBe(repoId);
});

test('adding an unreachable sync server does not block and still fires syncServerAdded', async () => {
	await pageA.evaluate(() => {
		window.__added = [];
		webstrate.on('syncServerAdded', (uri) => window.__added.push(uri));
		webstrate.addSyncServer('localhost:1');
	});
	// Connect timeout is 10s; the event fires once the attempt settles.
	expect(await waitForFunction(pageA, () => window.__added.length > 0, 15000)).toBe(true);
	// Loopback hosts use ws:// (coreUtils.syncServerUri).
	expect(await pageA.evaluate(() => window.__added)).toEqual(['ws://localhost:1']);
	expect(await pageA.evaluate(() => webstrate.getSyncServers())).toContain('localhost:1');
	// The page keeps working.
	await pageA.evaluate(() => (document.body.innerHTML = 'still editable'));
	expect(await pageA.evaluate(() => document.body.innerHTML)).toBe('still editable');
}, 30000);

test('removing a sync server fires syncServerRemoved and drops it from the list', async () => {
	await pageA.evaluate(() => {
		window.__removed = [];
		webstrate.on('syncServerRemoved', (uri) => window.__removed.push(uri));
		webstrate.removeSyncServer('localhost:1');
	});
	expect(await waitForFunction(pageA, () => window.__removed.length > 0)).toBe(true);
	expect(await pageA.evaluate(() => webstrate.getSyncServers())).not.toContain('localhost:1');
});

test('strate code can import the Automerge packages through the import map', async () => {
	// A string, so the test runner does not rewrite import() before it reaches the page.
	const result = await pageA.evaluate(`(async () => {
		const repoModule = await import('@automerge/automerge-repo');
		const core = await import('@automerge/automerge');
		const doc = core.from({ answer: 42 });
		return {
			sameRepoClass: repoModule.Repo === automerge.repo.constructor,
			validUrl: repoModule.isValidAutomergeUrl(automerge.rootHandle.url),
			fromWorks: doc.answer === 42,
			heads: core.getHeads(automerge.contentHandle.doc()).length > 0,
		};
	})()`);
	expect(result).toEqual({ sameRepoClass: true, validUrl: true, fromWorks: true, heads: true });
});
