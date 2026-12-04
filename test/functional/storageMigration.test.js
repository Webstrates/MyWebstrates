'use strict';

// Upgrading a browser profile from the automerge-repo 2 app to this build (MIGRATION.md §4.8):
// strates written by v2 must load after the new service worker takes over on the same origin.
//
// Needs a v2 build: scripts/buildV2Dist.sh (builds main into .cache/v2-dist). Skipped without it.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { freePort, sleep, startEnvironment, waitForFunction } from './harness.js';

const V2_DIST = resolve(import.meta.dirname, '../../.cache/v2-dist');

// Only the automerge-repo 3 service worker answers HEARTBEAT messages. (Its cache existing is not
// enough: the new worker creates it while installing, before it controls any page.)
const isControlledByNewServiceWorker = () =>
	new Promise((resolve) => {
		const controller = navigator.serviceWorker.controller;
		if (!controller) return resolve(false);
		const onMessage = (event) => {
			if (event.data?.type !== 'HEARTBEAT') return;
			navigator.serviceWorker.removeEventListener('message', onMessage);
			resolve(true);
		};
		navigator.serviceWorker.addEventListener('message', onMessage);
		controller.postMessage({ type: 'HEARTBEAT' });
		setTimeout(() => resolve(false), 500);
	});

const strates = [];
let port, profile, env;

describe.skipIf(!existsSync(V2_DIST))('migrating local data from automerge-repo 2', () => {
	beforeAll(async () => {
		port = await freePort();
		profile = mkdtempSync(join(tmpdir(), 'mywebstrates-migration-'));

		// 1. Use the v2 app: two strates with content and data.
		const v2 = await startEnvironment({ dist: V2_DIST, port, profile });
		await v2.installServiceWorker();
		for (const n of [1, 2]) {
			const url = await v2.newStrate();
			const page = await v2.openStrate(url, `v2-${n}`);
			await page.evaluate((n) => {
				document.body.innerHTML = `<h1 id="title">Strate ${n} from v2</h1><p>${'lorem '.repeat(50)}</p>`;
				webstrate.data.setItem('written-by', `v2 strate ${n}`);
			}, n);
			strates.push({ url, body: await page.evaluate(() => document.body.innerHTML) });
		}
		// automerge-repo 2 saves to IndexedDB asynchronously.
		await sleep(3000);
		await v2.stop();

		// 2. Deploy this build on the same origin; the profile keeps the v2 service worker.
		env = await startEnvironment({ port, profile });
		const page = await env.newPage('upgrade');
		await page.goto(`${env.origin}/`, { waitUntil: 'networkidle0' });
		// The browser fetches the changed service worker script on navigation; it installs,
		// skips waiting and claims the page.
		const upgraded = await waitForFunction(page, isControlledByNewServiceWorker, 30000);
		if (!upgraded) throw new Error('The new service worker did not take over');
		await page.close();
	}, 180000);

	afterAll(async () => {
		await env?.stop();
		if (profile) rmSync(profile, { recursive: true, force: true });
	});

	test('strates written by v2 load with their content and data', async () => {
		for (const [i, { url, body }] of strates.entries()) {
			const page = await env.openStrate(url, `v3-${i + 1}`);
			expect(await page.evaluate(() => document.body.innerHTML)).toBe(body);
			expect(await page.evaluate(() => webstrate.data.getItem('written-by'))).toBe(`v2 strate ${i + 1}`);
			await page.close();
		}
	}, 60000);

	test('the migration is recorded and the v2 database is kept as a backup', async () => {
		const page = await env.openStrate(strates[0].url, 'check');
		const databases = await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name));
		expect(databases).toEqual(expect.arrayContaining(['automerge', 'automerge-repo-subduction', 'mywebstrates-migration']));
		await page.close();
	});

	test('migrated strates can be edited and sync between pages', async () => {
		const pageA = await env.openStrate(strates[1].url, 'A');
		const pageB = await env.openStrate(strates[1].url, 'B');
		await pageA.evaluate(() => (document.getElementById('title').textContent = 'edited after migration'));
		expect(await waitForFunction(pageB, () => document.getElementById('title').textContent === 'edited after migration', 5000)).toBe(true);
		await env.reloadStrate(pageB);
		expect(await pageB.evaluate(() => document.getElementById('title').textContent)).toBe('edited after migration');
	}, 60000);
});

describe.skipIf(!existsSync(V2_DIST))('a page that is open during the upgrade', () => {
	let deployEnv, page, url;

	beforeAll(async () => {
		deployEnv = await startEnvironment({ dist: V2_DIST });
		await deployEnv.installServiceWorker();
		url = await deployEnv.newStrate();
		page = await deployEnv.openStrate(url, 'open-tab');
		await page.evaluate(() => (document.body.innerHTML = '<p id="open">written in a tab that stays open</p>'));
		await sleep(3000);
	}, 120000);

	afterAll(async () => {
		await deployEnv?.stop();
	});

	test('is reloaded into the new version and keeps its content', async () => {
		await deployEnv.restartServer({ dist: 'dist' });
		const reloaded = page.waitForNavigation({ waitUntil: 'networkidle0', timeout: 60000 });
		// Browsers check for a new service worker on navigation and periodically; trigger it now.
		await page.evaluate(() => navigator.serviceWorker.getRegistration().then((registration) => registration.update()));
		await reloaded;
		expect(await waitForFunction(page, () => window.webstrate && window.webstrate.loaded, 20000)).toBe(true);
		expect(await page.evaluate(isControlledByNewServiceWorker)).toBe(true);
		expect(await page.evaluate(() => document.getElementById('open')?.textContent)).toBe('written in a tab that stays open');
	}, 90000);
});
