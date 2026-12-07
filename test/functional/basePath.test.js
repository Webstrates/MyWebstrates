'use strict';

// The app served from a folder instead of the domain's root (e.g. https://host/~someone/mywebstrates/),
// as on a shared web server: the service worker's scope is that folder, routes are relative to it,
// and other sites on the same origin are left alone.

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { SAFARI, startEnvironment, waitForFunction } from './harness.js';

// With "s/" and "/s/" in it, like real home folders (/~clemens/...): strate URLs must only be
// recognised after the folder.
const BASE = '/~clemens/s/mywebstrates';
let env, root, url, id;

beforeAll(async () => {
	env = await startEnvironment({ basePath: BASE });
	root = env.origin.slice(0, -BASE.length);
	await env.installServiceWorker();
}, 120000);

afterAll(async () => {
	await env?.stop();
});

test('the service worker is registered for the app\'s folder', async () => {
	const page = await env.newPage('scope');
	let navigations = 0;
	page.on('framenavigated', (frame) => frame === page.mainFrame() && navigations++);
	await page.goto(`${env.origin}/`);
	const scopes = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname));
	expect(scopes).toEqual([`${BASE}/`]);
	expect(await waitForFunction(page, () => document.querySelectorAll('#content a').length === 3, 10000)).toBe(true);
	expect(await page.evaluate(() => Array.from(document.querySelectorAll('#content a')).map((a) => new URL(a.href).pathname)))
		.toEqual([`${BASE}/new`, `${BASE}/new`, `${BASE}/new`]);
	// The start page stays put (it used to take the folder for a ?s/ link and reload forever).
	await new Promise((r) => setTimeout(r, 1500));
	expect(navigations).toBe(1);
	await page.close();
});

test('a new strate lives under the folder and syncs between pages', async () => {
	url = await env.newStrate();
	expect(new URL(url).pathname).toMatch(new RegExp(`^${BASE}/s/[^/]+/$`));
	id = new URL(url).pathname.split('/s/').pop().replace(/\/$/, '');
	const pageA = await env.openStrate(url, 'A');
	const pageB = await env.openStrate(url, 'B');
	await pageA.evaluate(() => (document.body.innerHTML = '<h1 id="title">under a folder</h1>'));
	expect(await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'under a folder', 5000)).toBe(true);
	await env.reloadStrate(pageB);
	expect(await pageB.evaluate(() => document.getElementById('title')?.textContent)).toBe('under a folder');
	await pageA.close();
	await pageB.close();
});

test('assets are served under the strate\'s folder', async () => {
	const page = await env.openStrate(url, 'assets');
	await page.evaluate(() => webstrate.addAssetFromFile(new File(['asset text'], 'note.txt', { type: 'text/plain' })));
	expect(await page.evaluate(async (u) => (await fetch(u)).text(), `${url}note.txt`)).toBe('asset text');
	await page.close();
});

// Not in Safari: the adapter does not report new windows.
test.skipIf(SAFARI)('copies open under the folder', async () => {
	const page = await env.openStrate(url, 'copy');
	const opened = env.browser.waitForTarget((target) => target.type() === 'page'
		&& new URL(target.url()).pathname.startsWith(`${BASE}/s/`) && !target.url().includes(id), { timeout: 15000 });
	await page.evaluate(() => webstrate.copy());
	expect(new URL((await opened).url()).pathname).toMatch(new RegExp(`^${BASE}/s/`));
	await page.close();
});

test('a link of the form ?s/<id>/ works on a first visit', async () => {
	const page = await env.newPage('link');
	await page.goto(`${env.origin}/?s/${id}/`);
	expect(await waitForFunction(page, () => window.webstrate?.loaded && document.getElementById('title'), 20000)).toBe(true);
	expect(new URL(page.url()).pathname).toBe(`${BASE}/s/${id}/`);
	await page.close();
});

test('the P2P page loads under the folder', async () => {
	const page = await env.newPage('p2p');
	await page.goto(`${env.origin}/p2p`);
	expect(await waitForFunction(page, () => window.p2p, 15000)).toBe(true);
	await page.close();
});

test('other sites on the same origin are left alone', async () => {
	// Written after the server started: serve reads files on request.
	const siteRoot = env.siteRoot;
	mkdirSync(join(siteRoot, 'other'), { recursive: true });
	writeFileSync(join(siteRoot, 'other', 'news.html'), 'another site');
	const page = await env.openStrate(url, 'other');
	// "news" starts with "new": matched against the whole URL, this created a strate.
	expect(await page.evaluate(async (u) => (await fetch(u)).text(), `${root}/other/news.html`)).toBe('another site');
	expect(await page.evaluate(async (u) => (await fetch(u)).status, `${root}/s/${id}/`)).toBe(404);
	await page.close();
});
