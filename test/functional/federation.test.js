'use strict';

// Federation through a real Subduction sync server between separate browser profiles ("devices"),
// MIGRATION.md §4.4/§4.6. Needs subduction_cli matching @automerge/subduction 0.27.0 (CLI 0.22.0):
//   SUBDUCTION_BIN=/path/to/subduction npm run test:functional
// Skipped without it.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SAFARI, sleep, startEnvironment, waitForFunction } from './harness.js';
import { hasSyncServer, startSyncServer } from './syncServer.js';

let server, host;
const devices = [];

async function device(label) {
	const env = await startEnvironment();
	await env.installServiceWorker();
	devices.push(env);
	env.label = label;
	return env;
}

const strateUrl = (env, id) => `${env.origin}/s/${id}@${host}/`;

// Not in Safari: it needs two browsers at once, and safaridriver allows one session.
describe.skipIf(!hasSyncServer || SAFARI)('federation through a sync server', () => {
	let laptop, phone, laptopPage, phonePage, id;

	beforeAll(async () => {
		server = await startSyncServer();
		host = server.host;
		laptop = await device('laptop');
		phone = await device('phone');
	}, 120000);

	afterAll(async () => {
		for (const env of devices) await env.stop();
		await server?.remove();
	});

	test('a strate federated on one device loads on another through the server', async () => {
		const url = await laptop.newStrate();
		id = url.match(/\/s\/([^/@]+)/)[1];
		laptopPage = await laptop.openStrate(url, 'laptop');
		await laptopPage.evaluate(() => (document.body.innerHTML = '<h1 id="title">made on the laptop</h1>'));
		await laptopPage.evaluate((h) => {
			window.__added = [];
			webstrate.on('syncServerAdded', (uri) => window.__added.push(uri));
			webstrate.addSyncServer(h);
		}, host);
		expect(await waitForFunction(laptopPage, () => window.__added.length > 0, 15000)).toBe(true);
		expect(await laptopPage.evaluate(() => webstrate.getSyncServers())).toContain(host);

		phonePage = await phone.openStrate(strateUrl(phone, id), 'phone');
		expect(await phonePage.evaluate(() => document.getElementById('title')?.textContent)).toBe('made on the laptop');
	}, 60000);

	test('live edits flow both ways between the devices', async () => {
		await laptopPage.evaluate(() => (document.getElementById('title').textContent = 'edited on the laptop'));
		expect(await waitForFunction(phonePage, () => document.getElementById('title')?.textContent === 'edited on the laptop', 10000)).toBe(true);
		await phonePage.evaluate(() => document.body.appendChild(Object.assign(document.createElement('p'), { id: 'phone', textContent: 'from the phone' })));
		expect(await waitForFunction(laptopPage, () => document.getElementById('phone')?.textContent === 'from the phone', 10000)).toBe(true);
	}, 30000);

	test('signals reach the other device through the server', async () => {
		const laptopClientId = await laptopPage.evaluate(() => webstrate.clientId);
		await phonePage.evaluate(() => {
			window.__signals = [];
			webstrate.on('signal', (message, senderId) => window.__signals.push({ message, senderId }));
		});
		await laptopPage.evaluate(() => webstrate.signal('hello phone'));
		expect(await waitForFunction(phonePage, () => window.__signals.length > 0, 10000)).toBe(true);
		expect(await phonePage.evaluate(() => window.__signals[0])).toEqual({ message: 'hello phone', senderId: laptopClientId });
	}, 30000);

	// On a first visit the service worker serves the page before it has the strate (it does not look
	// strates up through sync servers), so without the strate's import map: the page reloads once.
	test('the strate\'s import map works on another device\'s first visit', async () => {
		await laptopPage.evaluate(() => {
			webstrate.importMap.addImport('federated-greeting', 'data:text/javascript,export default "hello from the import map"');
			const script = document.createElement('script');
			script.type = 'module';
			script.textContent = 'import greeting from "federated-greeting"; window.__greeting = greeting;';
			document.body.appendChild(script);
		});
		await sleep(1000);
		const desktop = await device('desktop');
		const desktopPage = await desktop.openStrate(strateUrl(desktop, id), 'desktop');
		expect(await waitForFunction(desktopPage, () => window.__greeting === 'hello from the import map', 15000)).toBe(true);
		await desktop.stop();
		devices.splice(devices.indexOf(desktop), 1);
	}, 60000);

	test('the server keeps the strate: a third device loads it after the laptop is gone', async () => {
		await sleep(1000);
		await laptop.stop();
		devices.splice(devices.indexOf(laptop), 1);
		const tablet = await device('tablet');
		const tabletPage = await tablet.openStrate(strateUrl(tablet, id), 'tablet');
		expect(await tabletPage.evaluate(() => document.getElementById('title')?.textContent)).toBe('edited on the laptop');
		expect(await tabletPage.evaluate(() => document.getElementById('phone')?.textContent)).toBe('from the phone');
	}, 90000);

	test('an edit made while offline syncs after reconnecting', async () => {
		// Take the phone offline by stopping the server, edit, restart the server on the same port.
		await server.stop();
		await phonePage.evaluate(() => (document.getElementById('phone').textContent = 'edited offline'));
		await server.restart();
		const tablet = devices.find((d) => d.label === 'tablet');
		const [tabletPage] = (await tablet.browser.pages()).filter((p) => p.url().includes(id));
		expect(await waitForFunction(tabletPage, () => document.getElementById('phone')?.textContent === 'edited offline', 30000)).toBe(true);
	}, 60000);
});
