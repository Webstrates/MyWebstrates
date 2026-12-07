'use strict';

// Federation through a real Subduction sync server between separate browser profiles ("devices"),
// MIGRATION.md §4.4/§4.6. Needs subduction_cli matching @automerge/subduction 0.27.0 (CLI 0.22.0):
//   SUBDUCTION_BIN=/path/to/subduction npm run test:functional
// Skipped without it.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { freePort, SAFARI, sleep, startEnvironment, waitForFunction } from './harness.js';

const BIN = process.env.SUBDUCTION_BIN;

let serverProcess, serverDir, host;
const devices = [];

async function startSyncServer() {
	const port = await freePort();
	host = `localhost:${port}`;
	serverDir = mkdtempSync(join(tmpdir(), 'subduction-'));
	const keySeed = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
	serverProcess = spawn(BIN, ['server', '--socket', `127.0.0.1:${port}`, '--service-name', host, '--data-dir', serverDir, '--key-seed', keySeed], { stdio: 'ignore' });
	const start = Date.now();
	for (;;) {
		const open = await new Promise((resolve) => {
			const socket = net.connect({ host: '127.0.0.1', port });
			socket.once('connect', () => (socket.end(), resolve(true)));
			socket.once('error', () => resolve(false));
		});
		if (open) return;
		if (Date.now() - start > 10000) throw new Error('Sync server did not start');
		await sleep(100);
	}
}

async function device(label) {
	const env = await startEnvironment();
	await env.installServiceWorker();
	devices.push(env);
	env.label = label;
	return env;
}

const strateUrl = (env, id) => `${env.origin}/s/${id}@${host}/`;

// Not in Safari: it needs two browsers at once, and safaridriver allows one session.
describe.skipIf(!BIN || !existsSync(BIN) || SAFARI)('federation through a sync server', () => {
	let laptop, phone, laptopPage, phonePage, id;

	beforeAll(async () => {
		await startSyncServer();
		laptop = await device('laptop');
		phone = await device('phone');
	}, 120000);

	afterAll(async () => {
		for (const env of devices) await env.stop();
		serverProcess?.kill();
		if (serverDir) rmSync(serverDir, { recursive: true, force: true });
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
		const port = Number(host.split(':')[1]);
		serverProcess.kill();
		await new Promise((resolve) => serverProcess.once('exit', resolve));
		await phonePage.evaluate(() => (document.getElementById('phone').textContent = 'edited offline'));
		serverProcess = spawn(BIN, ['server', '--socket', `127.0.0.1:${port}`, '--service-name', host, '--data-dir', serverDir, '--ephemeral-key'], { stdio: 'ignore' });
		const tablet = devices.find((d) => d.label === 'tablet');
		const [tabletPage] = (await tablet.browser.pages()).filter((p) => p.url().includes(id));
		expect(await waitForFunction(tabletPage, () => document.getElementById('phone')?.textContent === 'edited offline', 30000)).toBe(true);
	}, 60000);
});
