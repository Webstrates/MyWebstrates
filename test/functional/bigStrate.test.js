'use strict';

// A large real strate (test/data/2Hza8abPssx369KMRPs6ZASnJQo3.zip: ~1 MB of DOM, 770 changes,
// 18 assets, 6 MB) imported through webstrate.loadFromZip(), as a user would. Checks that it
// loads, syncs and survives a reload, and records timings for comparing automerge-repo
// versions (MIGRATION.md). Skipped when the zip is not present (test/data is not committed).
//
// Results are written to $MWS_BIG_STRATE_RESULTS (default: $TMPDIR/mywebstrates-big-strate.json).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FIREFOX, SAFARI, startEnvironment, waitForFunction } from './harness.js';

const ZIP = resolve(import.meta.dirname, '../data/2Hza8abPssx369KMRPs6ZASnJQo3.zip');
const RESULTS = process.env.MWS_BIG_STRATE_RESULTS ?? join(tmpdir(), 'mywebstrates-big-strate.json');
const ASSETS = 18;

const results = { startedAt: new Date().toISOString(), timings: {}, metrics: {}, pageErrors: [] };
let env, url, pageA, pageB;

const loaded = () => window.webstrate && window.webstrate.loaded;
// The strate is a running application whose scripts add (transient) UI after loading, so pages
// are compared by document state, not by their live DOM.
const documentState = (page) =>
	page.evaluate(() => ({
		heads: automerge.contentHandle.heads(),
		domJsonLength: JSON.stringify(automerge.contentDoc.dom).length,
		assets: webstrate.assets?.length,
		liveElements: document.getElementsByTagName('*').length,
	}));

async function memory(page) {
	if (FIREFOX) return {}; // page.metrics() is Chrome-only.
	const { JSHeapUsedSize, Nodes } = await page.metrics();
	return { jsHeapMB: Math.round(JSHeapUsedSize / 1e5) / 10, nodes: Nodes };
}

async function timed(name, fn) {
	const start = performance.now();
	const value = await fn();
	results.timings[name] = Math.round(performance.now() - start);
	return value;
}

// Not in Safari: it cannot be kept off sync.webstrates.net, which the imported strate federates with.
describe.skipIf(!existsSync(ZIP) || SAFARI)('big strate', () => {
	beforeAll(async () => {
		env = await startEnvironment();
		await env.installServiceWorker();
		const importerUrl = await env.newStrate();
		const importer = await env.openStrate(importerUrl, 'importer');

		// loadFromZip() opens a file picker, imports every document and opens the new strate.
		const newTab = env.browser
			.waitForTarget((t) => t.type() === 'page' && /\/s\/[^/]+\/?$/.test(t.url()) && t.url() !== importerUrl, { timeout: 120000 })
			.then((target) => target.page());
		const [chooser] = await Promise.all([importer.waitForFileChooser(), importer.evaluate(() => webstrate.loadFromZip())]);
		const importStart = performance.now();
		await chooser.accept([ZIP]);
		pageA = await newTab;
		pageA.on('pageerror', (error) => results.pageErrors.push(error.message));
		await pageA.waitForFunction(loaded, { timeout: 120000, polling: 100 });
		results.timings.importAndFirstLoad = Math.round(performance.now() - importStart);
		url = pageA.url();
		await importer.close();
	}, 180000);

	afterAll(async () => {
		results.finishedAt = new Date().toISOString();
		writeFileSync(RESULTS, JSON.stringify(results, null, 2));
		console.log(`Big strate results written to ${RESULTS}:\n${JSON.stringify(results.timings)}`);
		await env?.stop();
	});

	test('real Webstrates servers are unreachable from the test browser', async () => {
		const reachable = await pageA.evaluate(() =>
			fetch('https://sync.webstrates.net/', { mode: 'no-cors' }).then(() => true, () => false)
		);
		expect(reachable).toBe(false);
	});

	test('the imported strate has its DOM and all assets, and is protected', async () => {
		const state = await documentState(pageA);
		results.metrics.firstPage = { ...state, heads: undefined, ...(await memory(pageA)) };
		expect(state.domJsonLength).toBeGreaterThan(1000000);
		expect(state.assets).toBe(ASSETS);
		// Protected mode: edits below use { approved: true }, as the strate's own code must.
		expect(await pageA.evaluate(() => webstrate.isProtected)).toBe(true);
	});

	test('assets are served through the service worker', async () => {
		const fetched = await pageA.evaluate(async (base) => {
			const get = async (name) => {
				const response = await fetch(base + name);
				return { status: response.status, bytes: (await response.arrayBuffer()).byteLength, type: response.headers.get('content-type') };
			};
			return {
				favicon: await get('favicon.ico'),
				manifest: await get('manifest.json'),
				largeZip: await get('avatar-models.zip'),
				zipListing: (await fetch(base + 'avatar-models.zip?dir')).status,
			};
		}, url.endsWith('/') ? url : url + '/');
		results.metrics.assets = fetched;
		expect(fetched.favicon).toMatchObject({ status: 200, bytes: 15406 });
		expect(fetched.manifest).toMatchObject({ status: 200, bytes: 800 });
		expect(fetched.largeZip).toMatchObject({ status: 200, bytes: 4649231 });
		expect(fetched.zipListing).toBe(200);
	}, 60000);

	test('a second page loads the same DOM', async () => {
		pageB = await timed('secondPageLoad', () => env.openStrate(url, 'B'));
		const a = await documentState(pageA);
		const b = await documentState(pageB);
		results.metrics.secondPage = { ...b, heads: undefined, ...(await memory(pageB)) };
		expect(b.heads).toEqual(a.heads);
		expect(b.domJsonLength).toBe(a.domJsonLength);
		expect(b.assets).toBe(a.assets);
	}, 120000);

	test('an edit on one page reaches the other', async () => {
		await pageA.evaluate(() => {
			const marker = document.createElement('div', { approved: true });
			marker.id = 'big-strate-test-marker';
			document.body.appendChild(marker);
		});
		const synced = await timed('editLatencyAtoB', () =>
			waitForFunction(pageB, () => document.getElementById('big-strate-test-marker'), 20000)
		);
		expect(synced).toBe(true);
		await pageB.evaluate(() =>
			document.getElementById('big-strate-test-marker').setAttribute('data-from', 'B', { approved: true })
		);
		expect(
			await timed('editLatencyBtoA', () =>
				waitForFunction(pageA, () => document.getElementById('big-strate-test-marker')?.dataset.from === 'B', 20000)
			)
		).toBe(true);
	}, 60000);

	test('a burst of 200 text edits converges on both pages', async () => {
		await pageA.evaluate(() => {
			const marker = document.getElementById('big-strate-test-marker');
			for (let i = 0; i < 200; i++) marker.textContent += 'x';
		});
		expect(
			await timed('burst200', () =>
				waitForFunction(pageB, () => document.getElementById('big-strate-test-marker')?.textContent.length === 200, 30000)
			)
		).toBe(true);
	}, 60000);

	test('a reload restores the strate including the edits', async () => {
		const before = await documentState(pageA);
		await timed('reload', () => env.reloadStrate(pageA));
		const after = await documentState(pageA);
		results.metrics.afterReload = { ...after, heads: undefined, ...(await memory(pageA)) };
		expect(after.heads).toEqual(before.heads);
		expect(after.domJsonLength).toBe(before.domJsonLength);
		expect(await pageA.evaluate(() => document.getElementById('big-strate-test-marker')?.textContent.length)).toBe(200);
	}, 120000);
});
