'use strict';

// Old versions in URLs (report.md §3.1, §3.3, §3.6): /s/<id>/<version|tag|hash>/ shows a version in
// static mode, and the service worker's ?v=, ?raw, ?copy and ?dl, also for versions. Then the tag
// and untag events (§3.2), and tags in archived content documents (§3.3).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
import { sleep, twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, url, pageA, pageB, versionOne, hashOne;

const title = (page) => page.evaluate(() => document.getElementById('title')?.textContent);

/** Fetches a path relative to a strate URL from inside a page (so the service worker serves it). */
const fetchFrom = (page, base, path) =>
	page.evaluate(async (u) => {
		const response = await fetch(u);
		const bytes = new Uint8Array(await response.arrayBuffer());
		return {
			status: response.status,
			url: response.url,
			type: response.headers.get('content-type'),
			disposition: response.headers.get('content-disposition'),
			base64: btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')),
		};
	}, new URL(path, base).href);

const text = (response) => Buffer.from(response.base64, 'base64').toString();

const addAsset = (page, name, content) => page.evaluate(
	(n, c) => webstrate.addAssetFromFile(new File([c], n, { type: 'text/plain' })), name, content);

/** Opens a version page and waits until it has loaded. */
async function openVersion(path, label = 'version') {
	return env.openStrate(new URL(path, url).href, label);
}

beforeAll(async () => {
	({ env, url, pageA, pageB } = await twoPagesOnNewStrate());
	await addAsset(pageA, 'note.txt', 'note one');
	await pageA.evaluate(() => (document.body.innerHTML = '<h1 id="title">one</h1>'));
	await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'one', 5000);
	versionOne = await pageA.evaluate(() => webstrate.version);
	hashOne = await pageA.evaluate(() => webstrate.versionHash);
	await pageA.evaluate(() => webstrate.tag('first'));
	await addAsset(pageA, 'note.txt', 'note two');
	await pageA.evaluate(() => (document.getElementById('title').textContent = 'two'));
	await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'two', 5000);
}, 60000);

afterAll(async () => {
	await env?.stop();
});

describe('static mode', () => {
	test('a version number shows that version', async () => {
		const page = await openVersion(`${versionOne}/`);
		expect(await title(page)).toBe('one');
		expect(await page.evaluate(() => webstrate.isStatic)).toBe(true);
		expect(await page.evaluate(() => webstrate.version)).toBe(versionOne);
		expect(await page.evaluate(() => webstrate.versionHash)).toBe(hashOne);
		await page.close();
	});

	test('a tag and a version hash show the tagged version', async () => {
		for (const path of ['first/', `${hashOne}/`]) {
			const page = await openVersion(path);
			expect(await title(page)).toBe('one');
			expect(await page.evaluate(() => webstrate.tag())).toBe('first');
			await page.close();
		}
	});

	test('the live strate is not static and has no tag on its current version', async () => {
		expect(await pageA.evaluate(() => webstrate.isStatic)).toBe(false);
		expect(await pageA.evaluate(() => webstrate.tag())).toBeUndefined();
	});

	test('edits in static mode are not saved, and live edits do not reach it', async () => {
		const page = await openVersion('first/');
		await page.evaluate(() => (document.getElementById('title').textContent = 'edited in static mode'));
		await pageA.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<p id="later">later</p>'));
		await waitForFunction(pageB, () => document.getElementById('later'), 5000);
		expect(await page.evaluate(() => document.getElementById('later'))).toBeNull();
		expect(await title(pageA)).toBe('two');
		expect(await title(pageB)).toBe('two');
		await env.reloadStrate(page);
		expect(await title(page)).toBe('one');
		await page.close();
	});

	test('assets are those of the version', async () => {
		const page = await openVersion('first/');
		expect(await page.evaluate(async () => (await fetch('note.txt')).text())).toBe('note one');
		expect(await pageA.evaluate(async () => (await fetch('note.txt')).text())).toBe('note two');
		// Also from another page (the live one), and an asset added later is not in the version.
		expect(await pageA.evaluate(async () => (await fetch('first/note.txt')).text())).toBe('note one');
		await addAsset(pageA, 'later.txt', 'added later');
		expect(await page.evaluate(async () => (await fetch('later.txt')).status)).toBe(404);
		expect(await pageA.evaluate(async () => (await fetch('first/later.txt')).status)).toBe(404);
		expect(await pageA.evaluate(async () => (await fetch('later.txt')).text())).toBe('added later');
		await page.close();
	});

	test('a version page is not a client of the strate', async () => {
		const page = await openVersion('first/');
		await sleep(6000); // pages announce themselves every 5 s
		expect(await pageA.evaluate(() => webstrate.clients.length)).toBe(2);
		expect(await page.evaluate(() => webstrate.clients.length)).toBe(0);
		await page.close();
	}, 20000);

	test('a strate transcluded with a relative address is transcluded on version pages too', async () => {
		const otherUrl = await env.newStrate();
		const otherId = new URL(otherUrl).pathname.match(/\/s\/([^/]+)/)[1];
		await pageA.evaluate((id) => document.body.insertAdjacentHTML('beforeend', `<iframe id="other" src="../${id}/"></iframe>`), otherId);
		await waitForFunction(pageB, () => document.getElementById('other'), 5000);
		const version = await pageA.evaluate(() => webstrate.version);
		const page = await openVersion(`${version}/`);
		expect(await waitForFunction(page, () => document.getElementById('other')?.contentWindow?.webstrate?.loaded, 20000)).toBe(true);
		expect(await page.evaluate(() => document.getElementById('other').contentWindow.webstrate.webstrateId)).toBe(otherId);
		await page.close();
		await pageA.evaluate(() => document.getElementById('other').remove());
	}, 40000);

	test('a version address with a sync server in it is a version page', async () => {
		// The server part used to swallow the version ("localhost:1/first"), so the live strate showed.
		const withServer = url.replace(/\/s\/([^/]+)\/$/, '/s/$1@localhost:1/');
		const page = await env.openStrate(new URL('first/', withServer).href, 'version with server');
		expect(await page.evaluate(() => webstrate.isStatic)).toBe(true);
		expect(await title(page)).toBe('one');
		expect(await page.evaluate(() => webstrate.getSyncServers())).toContain('localhost:1');
		await page.close();
	}, 30000);

	test('version 0 is the empty strate from before it was created', async () => {
		const page = await openVersion('0/');
		expect(await page.evaluate(() => document.body.innerHTML.trim())).toBe('');
		expect(await page.evaluate(() => webstrate.version)).toBe(0);
		await page.close();
	});

	test('an unknown version says so', async () => {
		const page = await env.newPage('unknown');
		await page.goto(new URL('nosuchtag/', url).href, { waitUntil: 'networkidle0' });
		expect(await waitForFunction(page, () => document.body.textContent.includes('Could not find version'), 10000)).toBe(true);
		await page.close();
	});

	test('?v= redirects to the version', async () => {
		const page = await env.newPage('v');
		await page.goto(new URL('?v=first', url).href, { waitUntil: 'networkidle0' });
		expect(new URL(page.url()).pathname).toBe(new URL('first/', url).pathname);
		expect(await waitForFunction(page, () => window.webstrate?.loaded, 20000)).toBe(true);
		expect(await title(page)).toBe('one');
		await page.close();
	});
});

describe('?raw, ?dl and ?copy', () => {
	test('?raw of a version', async () => {
		// (As stored: with wids, and elements added through innerHTML have upper case tag names.)
		expect(text(await fetchFrom(pageA, url, 'first/?raw'))).toMatch(/<h1 [^>]*id="title">one<\/h1>/i);
		expect(text(await fetchFrom(pageA, url, '?raw'))).toMatch(/<h1 [^>]*id="title">two<\/h1>/i);
	});

	test('?dl downloads the strate, or a version, as a zip', async () => {
		const id = new URL(url).pathname.split('/s/').pop().replace(/\/$/, '');
		for (const [path, heading, note, name, files] of [
			['?dl', 'two', 'note two', `${id}.zip`, ['data.json', 'index.html', 'later.txt', 'meta.json', 'note.txt']],
			['first/?dl', 'one', 'note one', `${id}-first.zip`, ['data.json', 'index.html', 'meta.json', 'note.txt']],
		]) {
			const response = await fetchFrom(pageA, url, path);
			expect(response.type).toBe('application/zip');
			expect(response.disposition).toBe(`attachment; filename="${name}"`);
			const zip = new ZipReader(new BlobReader(new Blob([Buffer.from(response.base64, 'base64')])));
			const entries = Object.fromEntries((await zip.getEntries()).map((entry) => [entry.filename, entry]));
			expect(Object.keys(entries).sort()).toEqual(files);
			expect(await entries['index.html'].getData(new TextWriter())).toMatch(new RegExp(`<h1 id="title">${heading}</h1>`, 'i'));
			expect(await entries['note.txt'].getData(new TextWriter())).toBe(note);
			await zip.close();
		}
	});

	test('?copy makes a new strate and opens it, also from a version', async () => {
		for (const [path, heading] of [['?copy', 'two'], ['first/?copy', 'one']]) {
			const page = await env.newPage('copy');
			await page.goto(new URL(path, url).href, { waitUntil: 'networkidle0' });
			expect(await waitForFunction(page, () => window.webstrate?.loaded, 20000)).toBe(true);
			expect(page.url()).not.toContain(new URL(url).pathname);
			expect(page.url()).not.toContain('copy');
			expect(await title(page)).toBe(heading);
			expect(await page.evaluate(() => webstrate.isStatic)).toBe(false);
			expect(await page.evaluate(() => webstrate.tags)).toEqual({});
			await page.close();
		}
	});
});

describe('tags', () => {
	test('tag and untag events reach all pages', async () => {
		await pageB.evaluate(() => {
			window.__tagEvents = [];
			webstrate.on('tag', (version, label, hash) => window.__tagEvents.push(['tag', version, label, hash]));
			webstrate.on('untag', (version, label, hash) => window.__tagEvents.push(['untag', version, label, hash]));
		});
		const version = await pageA.evaluate(() => webstrate.version);
		const hash = await pageA.evaluate(() => webstrate.versionHash);
		await pageA.evaluate(() => webstrate.tag('second'));
		expect(await waitForFunction(pageB, () => window.__tagEvents.length === 1, 5000)).toBe(true);
		await pageA.evaluate(() => webstrate.untag('second'));
		expect(await waitForFunction(pageB, () => window.__tagEvents.length === 2, 5000)).toBe(true);
		expect(await pageB.evaluate(() => window.__tagEvents)).toEqual([
			['tag', version, 'second', hash],
			['untag', version, 'second', hash],
		]);
	});

	test('tag() can tag an older version', async () => {
		await pageA.evaluate((v) => webstrate.tag('also-first', v), versionOne);
		expect(await pageA.evaluate(() => webstrate.tags['also-first'].versionHash)).toBe(hashOne);
		const page = await openVersion('also-first/');
		expect(await title(page)).toBe('one');
		await page.close();
	});

	test('tag names cannot begin with a digit or contain periods (they name versions in URLs)', async () => {
		expect(await pageA.evaluate(() => { try { webstrate.tag('1st'); } catch (e) { return e.message; } })).toMatch(/number/);
		expect(await pageA.evaluate(() => { try { webstrate.tag('v1.0'); } catch (e) { return e.message; } })).toMatch(/periods/);
	});
});

describe('tags in archived content documents', () => {
	let page;

	beforeAll(async () => {
		// archiveHistory() asks for confirmation and reloads the page after five seconds.
		page = await env.openStrate(url, 'archiver');
		page.on('dialog', (dialog) => dialog.accept());
		const contentBefore = await page.evaluate(() => automerge.rootDoc.content);
		await page.evaluate(() => webstrate.archiveHistory());
		expect(await page.evaluate(() => automerge.rootDoc.content)).not.toBe(contentBefore);
		await page.close();
		await env.reloadStrate(pageA);
		await pageA.evaluate(() => (document.getElementById('title').textContent = 'after archiving'));
		await env.reloadStrate(pageB);
		await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'after archiving', 5000);
	}, 60000);

	test('an archived tag opens in static mode', async () => {
		expect(await pageA.evaluate(() => webstrate.tags.first.contentDocId !== automerge.contentHandle.documentId)).toBe(true);
		const page = await openVersion('first/');
		expect(await title(page)).toBe('one');
		expect(await page.evaluate(async () => (await fetch('note.txt')).text())).toBe('note one');
		await page.close();
	});

	test('copy() of an archived tag', async () => {
		const copyId = await pageA.evaluate(async () => (await webstrate.copy({ version: 'first', openInNewTab: false })).documentId);
		const page = await env.openStrate(new URL(`../${copyId}/`, url).href, 'archived copy');
		expect(await title(page)).toBe('one');
		await page.close();
	});

	test('restore() of an archived tag brings it back on all pages', async () => {
		await pageA.evaluate(() => webstrate.restore('first'));
		expect(await waitForFunction(pageA, () => document.getElementById('title')?.textContent === 'one', 5000)).toBe(true);
		expect(await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'one', 5000)).toBe(true);
		expect(await pageB.evaluate(async () => (await fetch('note.txt')).text())).toBe('note one');
		await env.reloadStrate(pageB);
		expect(await title(pageB)).toBe('one');
	});
});
