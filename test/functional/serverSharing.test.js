'use strict';

// What the service worker syncs with sync servers. It looks a strate up through the strate's own
// servers (the one in its URL and its federations), so ?copy, ?raw, ?dl and assets work for strates
// this device has never opened (a student copying a class prototype). And it never gives a
// server documents of other strates: each device holds every strate it has opened, and these
// must not leak to other strates' servers. Three sync servers: A and C serve the prototype,
// B another strate; one strate has no server. Needs SUBDUCTION_BIN, as federation.test.js.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { SAFARI, sleep, startEnvironment, waitForFunction } from './harness.js';
import { hasSyncServer, startSyncServer } from './syncServer.js';

const servers = {};
const devices = [];
let teacher, prototype, secret, offline;

async function device(label) {
	const env = await startEnvironment();
	await env.installServiceWorker();
	devices.push(env);
	env.label = label;
	return env;
}

const title = (page) => page.evaluate(() => document.getElementById('title')?.textContent);
const strateUrl = (env, id, server) => `${env.origin}/s/${id}${server ? '@' + server.host : ''}/`;
const idOf = (url) => new URL(url).pathname.match(/\/s\/([^/@]+)/)[1];
const serverOf = (url) => new URL(url).pathname.match(/\/s\/[^/@]+@([^/]+)/)?.[1];

async function addServer(page, server) {
	await page.evaluate((host) => {
		window.__added ??= [];
		webstrate.on('syncServerAdded', (uri) => window.__added.push(uri));
		webstrate.addSyncServer(host);
	}, server.host);
	expect(await waitForFunction(page, (host) => window.__added.some((uri) => uri.includes(host)), 15000, server.host)).toBe(true);
}

/** A strate on the teacher's device with a heading, an asset and these servers. */
async function strate(label, heading, serverList) {
	const url = await teacher.newStrate();
	const page = await teacher.openStrate(url, label);
	await page.evaluate((h) => (document.body.innerHTML = `<h1 id="title">${h}</h1>`), heading);
	await page.evaluate((n, c) => webstrate.addAssetFromFile(new File([c], n, { type: 'text/plain' })), `${label}.txt`, `${label} asset`);
	for (const server of serverList) await addServer(page, server);
	const ids = await page.evaluate(() => [automerge.rootHandle.documentId, automerge.contentHandle.documentId,
		...Object.values(webstrate.assets).map((asset) => asset.id)]);
	return { id: idOf(url), page, ids };
}

/**
 * A page on a new device that syncs with one server only, to ask it for documents (a new device
 * each time: documents found earlier would be in the device's storage).
 */
async function probeFor(server) {
	const env = await device(`probe ${server.host}`);
	const page = await env.openStrate(await env.newStrate(), `probe ${server.host}`);
	await addServer(page, server);
	page.close = async () => {
		await env.stop();
		devices.splice(devices.indexOf(env), 1);
	};
	return page;
}

/** Which of the documents the probe page's server has (each looked up for up to 10 s). */
const found = (page, ids) => page.evaluate((list) => Promise.all(list.map((id) => Promise.race([
	automerge.repo.find(`automerge:${id}`).then((handle) => Boolean(handle.doc()), () => false),
	new Promise((resolve) => setTimeout(() => resolve(false), 10000)),
]))), ids);

/** Fetches a URL from a page of the device (so the service worker serves it). */
const fetchFrom = (page, url) => page.evaluate(async (u) => {
	const response = await fetch(u);
	const bytes = new Uint8Array(await response.arrayBuffer());
	return { status: response.status, base64: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')) };
}, url);
const text = (response) => Buffer.from(response.base64, 'base64').toString();

async function goTo(env, url, label) {
	const page = await env.newPage(label);
	await page.goto(url, { waitUntil: 'networkidle0' });
	expect(await waitForFunction(page, () => window.webstrate?.loaded, 30000)).toBe(true);
	return page;
}

// Not in Safari: it needs several browsers at once, and safaridriver allows one session.
describe.skipIf(!hasSyncServer || SAFARI)('the service worker and sync servers', () => {
	beforeAll(async () => {
		for (const name of ['a', 'b', 'c']) servers[name] = await startSyncServer();
		teacher = await device('teacher');
		prototype = await strate('prototype', 'the assignment', [servers.a, servers.c]);
		secret = await strate('secret', 'private notes', [servers.b]);
		offline = await strate('offline', 'on this device only', []);
		// The teacher's service worker serves strates of all three servers, so it is connected to
		// each of them while holding the others' documents.
		await (await goTo(teacher, strateUrl(teacher, prototype.id, servers.a), 'prototype at a')).close();
		await (await goTo(teacher, strateUrl(teacher, secret.id, servers.b), 'secret at b')).close();
		expect(text(await fetchFrom(secret.page, `${strateUrl(teacher, prototype.id, servers.c)}?raw`))).toContain('the assignment');
		// Edits while the service worker is connected to all servers.
		await secret.page.evaluate(() => (document.getElementById('title').textContent = 'private notes, edited'));
		await offline.page.evaluate(() => (document.getElementById('title').textContent = 'on this device only, edited'));
		await sleep(1500);
	}, 180000);

	afterAll(async () => {
		for (const env of devices) await env.stop();
		for (const server of Object.values(servers)) await server.remove();
	});

	describe('looking strates up through their servers', () => {
		let student, copyId;

		test('?copy of a strate the device has never opened, at the same server', async () => {
			student = await device('student');
			const page = await goTo(student, `${strateUrl(student, prototype.id, servers.a)}?copy`, 'copy');
			copyId = idOf(page.url());
			expect(copyId).not.toBe(prototype.id);
			expect(serverOf(page.url())).toBe(servers.a.host);
			expect(await title(page)).toBe('the assignment');
			expect(await page.evaluate(async () => (await fetch('prototype.txt')).text())).toBe('prototype asset');
			// The copy syncs: the teacher opens it through the other server, and sees an edit.
			await page.evaluate(() => (document.getElementById('title').textContent = 'my answer'));
			const teacherPage = await goTo(teacher, strateUrl(teacher, copyId, servers.c), 'student copy');
			expect(await waitForFunction(teacherPage, () => document.getElementById('title')?.textContent === 'my answer', 15000)).toBe(true);
			await teacherPage.close();
		}, 90000);

		test('?copy&local keeps the copy on this device', async () => {
			const page = await goTo(student, `${strateUrl(student, prototype.id, servers.a)}?copy&local`, 'local copy');
			expect(serverOf(page.url())).toBeUndefined();
			expect(await title(page)).toBe('the assignment');
			expect(await page.evaluate(() => webstrate.getSyncServers())).toEqual([]);
			const id = idOf(page.url());
			await sleep(1500);
			const probeA = await probeFor(servers.a);
			expect(await found(probeA, [id, copyId])).toEqual([false, true]);
			await probeA.close();
		}, 90000);

		test('webstrate.copy() opens the copy at the same server, unless local', async () => {
			const page = (await student.browser.pages()).find((p) => p.url().includes(copyId));
			for (const [local, server] of [[false, servers.a.host], [true, undefined]]) {
				const before = new Set(student.browser.targets());
				const id = await page.evaluate(async (l) => (await webstrate.copy({ local: l, openInNewTab: true })).documentId, local);
				const opened = await student.browser.waitForTarget((target) => !before.has(target) && target.url().includes(id), { timeout: 15000 });
				expect(serverOf(opened.url())).toBe(server);
			}
		}, 60000);

		test('?raw, ?dl and assets of a strate the device has never opened', async () => {
			const reader = await device('reader');
			const page = await reader.newPage('reader');
			await page.goto(`${reader.origin}/`, { waitUntil: 'networkidle0' });
			const base = strateUrl(reader, prototype.id, servers.a);
			const asset = await fetchFrom(page, `${base}prototype.txt`);
			expect([asset.status, text(asset)]).toEqual([200, 'prototype asset']);
			expect(text(await fetchFrom(page, `${base}?raw`))).toContain('the assignment');
			const zip = new ZipReader(new BlobReader(new Blob([Buffer.from((await fetchFrom(page, `${base}?dl`)).base64, 'base64')])));
			const entries = Object.fromEntries((await zip.getEntries()).map((entry) => [entry.filename, entry]));
			expect(await entries['prototype.txt'].getData(new TextWriter())).toBe('prototype asset');
			await zip.close();
		}, 90000);

		test('?copy through a second server while the first is down', async () => {
			await servers.a.stop();
			try {
				const late = await device('late student');
				const page = await goTo(late, `${strateUrl(late, prototype.id, servers.c)}?copy`, 'copy at c');
				expect(serverOf(page.url())).toBe(servers.c.host);
				expect(await title(page)).toBe('the assignment');
			} finally {
				await servers.a.restart();
			}
		}, 90000);
	});

	describe('no documents reach other strates\' servers', () => {
		test('each server has its own strates\' documents only', async () => {
			for (const [name, own, others] of [
				['a', prototype, [secret, offline]],
				['c', prototype, [secret, offline]],
				['b', secret, [prototype, offline]],
			]) {
				const probe = await probeFor(servers[name]);
				expect(await found(probe, own.ids), `server ${name} has its own strate`).toEqual(own.ids.map(() => true));
				const otherIds = others.flatMap((other) => other.ids);
				expect(await found(probe, otherIds), `server ${name} has no other documents`).toEqual(otherIds.map(() => false));
				await probe.close();
			}
		}, 120000);

		test('a server named in a strate\'s URL gets that strate, and nothing else', async () => {
			await (await goTo(teacher, strateUrl(teacher, offline.id, servers.b), 'offline at b')).close();
			await sleep(1500);
			const probe = await probeFor(servers.b);
			expect(await found(probe, [offline.id])).toEqual([true]);
			expect(await found(probe, prototype.ids)).toEqual(prototype.ids.map(() => false));
			await probe.close();
		}, 60000);
	});
});
