'use strict';

// Federation between different browsers through a local Subduction sync server: Chrome and
// Firefox, plus Safari with MWS_TEST_SAFARI=true (its windows take over the screen; quit Safari
// first). Needs SUBDUCTION_BIN (see syncServer.js) and runs only in the default (Chrome) run.
//
// Safari is safe here although it cannot be kept off real servers (see bigStrate.test.js): the
// strate is new and only federates with the local server.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { sleep, startEnvironment, waitForFunction } from './harness.js';
import { hasSyncServer, startSyncServer } from './syncServer.js';

const FIREFOX_PATH = process.env.FIREFOX_PATH ?? '/Applications/Firefox.app/Contents/MacOS/firefox';
const BROWSERS = ['chrome', 'firefox', ...(process.env.MWS_TEST_SAFARI === 'true' ? ['safari'] : [])];
const KEYSTROKES = 40; // per browser

const enabled = hasSyncServer && !process.env.MWS_TEST_BROWSER && existsSync(FIREFOX_PATH);

describe.skipIf(!enabled)(`federation between ${BROWSERS.join(', ')}`, () => {
	let server, id;
	const envs = [];
	const pages = {}; // browser name -> page on the federated strate

	const others = (name) => Object.entries(pages).filter(([other]) => other !== name);

	beforeAll(async () => {
		server = await startSyncServer();
		for (const browser of BROWSERS) {
			const env = await startEnvironment({ browser });
			envs.push(env);
			await env.installServiceWorker();
		}
	}, 180000);

	afterAll(async () => {
		for (const env of envs) await env.stop().catch(() => {});
		await server?.remove();
	});

	test('a strate made in Chrome loads in every other browser', async () => {
		const [chrome, ...rest] = envs;
		const url = await chrome.newStrate();
		id = url.match(/\/s\/([^/@]+)/)[1];
		pages.chrome = await chrome.openStrate(url, 'chrome');
		await pages.chrome.evaluate(() => (document.body.innerHTML = '<h1 id="title">made in chrome</h1>'));
		await pages.chrome.evaluate((host) => {
			window.__added = [];
			webstrate.on('syncServerAdded', (uri) => window.__added.push(uri));
			webstrate.addSyncServer(host);
		}, server.host);
		expect(await waitForFunction(pages.chrome, () => window.__added.length > 0, 15000)).toBe(true);

		for (const env of rest) {
			pages[env.browserName] = await env.openStrate(`${env.origin}/s/${id}@${server.host}/`, env.browserName);
			expect(await pages[env.browserName].evaluate(() => document.getElementById('title')?.textContent)).toBe('made in chrome');
		}
	}, 120000);

	test('an edit made in each browser reaches all the others', async () => {
		for (const [name, page] of Object.entries(pages)) {
			await page.evaluate((n) => document.body.appendChild(Object.assign(document.createElement('p'), { id: `from-${n}`, textContent: `from ${n}` })), name);
			for (const [other, otherPage] of others(name)) {
				expect(await waitForFunction(otherPage, (n) => document.getElementById(`from-${n}`)?.textContent === `from ${n}`, 10000, name), `${name} -> ${other}`).toBe(true);
			}
		}
	}, 60000);

	test('signals from each browser reach all the others', async () => {
		for (const page of Object.values(pages)) {
			await page.evaluate(() => {
				window.__signals = [];
				webstrate.on('signal', (message, senderId) => window.__signals.push({ message, senderId }));
			});
		}
		for (const [name, page] of Object.entries(pages)) {
			const clientId = await page.evaluate(() => webstrate.clientId);
			await page.evaluate((n) => webstrate.signal(`hello from ${n}`), name);
			for (const [other, otherPage] of others(name)) {
				const received = (n) => window.__signals.some((s) => s.message === `hello from ${n}`);
				expect(await waitForFunction(otherPage, received, 10000, name), `${name} -> ${other}`).toBe(true);
				const signal = await otherPage.evaluate((n) => window.__signals.find((s) => s.message === `hello from ${n}`), name);
				expect(signal.senderId).toBe(clientId);
			}
		}
	}, 60000);

	test('concurrent typing in all browsers converges', async () => {
		const [first] = Object.values(pages);
		// Start from text, not an empty body (Firefox would put a <br> into it).
		await first.evaluate(() => {
			document.body.textContent = 'start';
			document.body.setAttribute('contenteditable', 'true');
		});
		for (const page of Object.values(pages)) {
			expect(await waitForFunction(page, () => document.body.textContent === 'start' && document.body.isContentEditable, 10000)).toBe(true);
		}
		const chars = '23456789abcdefghijkmnpqrstuvwxyz';
		await Promise.all(
			Object.values(pages).map(async (page) => {
				for (let i = 0; i < KEYSTROKES; i++) {
					await page.type('body', chars[(Math.random() * chars.length) | 0]);
					await sleep(Math.random() * 30);
				}
			})
		);
		const expected = 'start'.length + KEYSTROKES * Object.keys(pages).length;
		let bodies = [];
		const begin = Date.now();
		while (Date.now() - begin < 20000) {
			bodies = await Promise.all(Object.values(pages).map((page) => page.evaluate(() => document.body.innerHTML)));
			if (bodies[0].length === expected && bodies.every((body) => body === bodies[0])) break;
			await sleep(250);
		}
		expect(bodies.map((body) => body.length)).toEqual(Object.keys(pages).map(() => expected));
		expect(new Set(bodies).size).toBe(1);
	}, 120000);

	test('edits made in two browsers while the server is down merge after it is back', async () => {
		const [a, b] = Object.keys(pages);
		await pages[a].evaluate(() => (document.body.innerHTML = '<p id="x">x</p><p id="y">y</p>'));
		for (const page of Object.values(pages)) {
			expect(await waitForFunction(page, () => document.getElementById('y')?.textContent === 'y', 10000)).toBe(true);
		}
		await server.stop();
		await pages[a].evaluate(() => (document.getElementById('x').textContent = 'x offline'));
		await pages[b].evaluate(() => (document.getElementById('y').textContent = 'y offline'));
		await server.restart();
		const merged = () => document.getElementById('x')?.textContent === 'x offline' && document.getElementById('y')?.textContent === 'y offline';
		for (const [name, page] of Object.entries(pages)) {
			expect(await waitForFunction(page, merged, 30000), name).toBe(true);
		}
	}, 90000);
});
