'use strict';

// Assets, adapted from Webstrates tests/functional-tests/3-assets.mjs and 3-asset-copying.mjs
// (d2a1636). Upstream uploads through the server's HTTP API; here assets are Automerge documents
// added with webstrate.addAssetFromFile() and served by the service worker at /s/<id>/<name>.
// Server-side cases (searchable CSVs, shared files and caches, permissions, ZIP bombs) do not
// apply.
//
// Known failures (test.fails, also on main):
// - webstrate.assets does not show added or deleted assets: a comma instead of && in
//   coreDocument.processPatches (`... && mimeType, assetPatch.values[0].id`) throws in the
//   change listener, so automerge.contentDoc is not updated. The stored document is right, so
//   the lists here come from ?assets, which the service worker reads from the document.
// - deleteAsset checks `if (toRemove)`, so the asset at index 0 is never deleted.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { sleep, twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, url, pageA, pageB, zipBase64;

beforeAll(async () => {
	({ env, url, pageA, pageB } = await twoPagesOnNewStrate());
	const zip = new ZipWriter(new BlobWriter('application/zip'));
	await zip.add('readme.txt', new TextReader('inside the zip'));
	await zip.add('folder/data.json', new TextReader('{"zipped":true}'));
	zipBase64 = Buffer.from(await (await zip.close()).arrayBuffer()).toString('base64');
});

afterAll(async () => {
	await env?.stop();
});

/** Adds a file as an asset on a page; content is text, or base64 with `base64: true`. */
const addAsset = (page, name, content, type, base64 = false) =>
	page.evaluate(
		async (n, c, t, b) => {
			const bytes = b ? Uint8Array.from(atob(c), (ch) => ch.charCodeAt(0)) : new TextEncoder().encode(c);
			return webstrate.addAssetFromFile(new File([bytes], n, { type: t }));
		},
		name, content, type, base64
	);

/** Fetches a path relative to a strate URL from inside a page (so the service worker serves it). */
const fetchFrom = (page, base, path) =>
	page.evaluate(async (u) => {
		const response = await fetch(u);
		return { status: response.status, type: response.headers.get('content-type'), text: await response.text() };
	}, new URL(path, base).href);

/** Asset names in the stored document (?assets), as served on `page` for the strate at `base`. */
const assetNames = async (page, base = url) => JSON.parse((await fetchFrom(page, base, '?assets')).text).map((asset) => asset.fileName).sort();
const hasAsset = async (page, name, base = url) => (await assetNames(page, base)).includes(name);
async function eventually(check, timeout = 5000) {
	const start = Date.now();
	while (Date.now() - start < timeout) {
		if (await check()) return true;
		await sleep(100);
	}
	return false;
}

test('an asset added with addAssetFromFile is listed on both pages', async () => {
	const asset = await addAsset(pageA, 'hello.txt', 'hello asset', 'text/plain');
	expect(asset).toMatchObject({ fileName: 'hello.txt', mimeType: 'text/plain', fileSize: 11 });
	expect(await eventually(() => hasAsset(pageB, 'hello.txt'))).toBe(true);
});

test.fails('webstrate.assets lists an added asset', async () => {
	expect(await waitForFunction(pageB, () => Object.values(webstrate.assets).some((a) => a.fileName === 'hello.txt'), 5000)).toBe(true);
});

test('an asset is served from its URL with its type, on both pages', async () => {
	for (const page of [pageA, pageB]) {
		expect(await fetchFrom(page, url, 'hello.txt')).toEqual({ status: 200, type: 'text/plain', text: 'hello asset' });
	}
});

test('?assets lists the assets', async () => {
	const response = await fetchFrom(pageA, url, '?assets');
	expect(response.status).toBe(200);
	expect(JSON.parse(response.text).map((asset) => asset.fileName)).toEqual(['hello.txt']);
});

test('a missing asset is a 404', async () => {
	expect((await fetchFrom(pageA, url, 'nothing-here.txt')).status).toBe(404);
});

test('adding a file with the same name replaces the asset', async () => {
	await addAsset(pageA, 'hello.txt', 'hello again', 'text/plain');
	await sleep(1000);
	expect(await assetNames(pageB)).toEqual(['hello.txt']);
	expect((await fetchFrom(pageB, url, 'hello.txt')).text).toBe('hello again');
});

test('files inside a ZIP asset can be listed and fetched', async () => {
	await addAsset(pageA, 'archive.zip', zipBase64, 'application/zip', true);
	expect(await eventually(() => hasAsset(pageB, 'archive.zip'))).toBe(true);
	const listing = await fetchFrom(pageB, url, 'archive.zip?dir');
	expect(listing.status).toBe(200);
	expect(JSON.parse(listing.text).sort()).toEqual(['folder/data.json', 'readme.txt']);
	expect(await fetchFrom(pageB, url, 'archive.zip/readme.txt')).toMatchObject({ status: 200, text: 'inside the zip' });
	expect(await fetchFrom(pageB, url, 'archive.zip/folder/data.json')).toMatchObject({ status: 200, type: 'application/json', text: '{"zipped":true}' });
	expect((await fetchFrom(pageB, url, 'archive.zip/missing.txt')).status).toBe(404);
});

test('copy() and clone() keep the assets, and the copies serve them (upstream PR #144)', async () => {
	for (const method of ['copy', 'clone']) {
		const id = await pageA.evaluate(async (m) => (await webstrate[m]({ openInNewTab: false })).documentId, method);
		const copyUrl = `${env.origin}/s/${id}/`;
		const copy = await env.openStrate(copyUrl, method);
		expect(await assetNames(copy, copyUrl)).toEqual(['archive.zip', 'hello.txt']);
		expect((await fetchFrom(copy, copyUrl, 'hello.txt')).text).toBe('hello again');
		expect((await fetchFrom(copy, copyUrl, 'archive.zip/readme.txt')).text).toBe('inside the zip');
		await copy.close();
	}
});

test('restoring an older version restores the assets of that version', async () => {
	await pageA.evaluate(() => webstrate.tag('two-assets'));
	await addAsset(pageA, 'later.txt', 'added later', 'text/plain');
	expect(await eventually(() => hasAsset(pageA, 'later.txt'))).toBe(true);
	await pageA.evaluate(() => webstrate.restore('two-assets'));
	expect(await eventually(async () => !(await hasAsset(pageB, 'later.txt')))).toBe(true);
	expect(await assetNames(pageB)).toEqual(['archive.zip', 'hello.txt']);
	expect((await fetchFrom(pageB, url, 'later.txt')).status).toBe(404);
});

test('a copy of a tagged version keeps the assets alive at that tag', async () => {
	await addAsset(pageA, 'after-tag.txt', 'after the tag', 'text/plain');
	expect(await eventually(() => hasAsset(pageA, 'after-tag.txt'))).toBe(true);
	const id = await pageA.evaluate(async () => (await webstrate.copy({ version: 'two-assets', openInNewTab: false })).documentId);
	const copyUrl = `${env.origin}/s/${id}/`;
	const copy = await env.openStrate(copyUrl, 'tag-copy');
	expect(await assetNames(copy, copyUrl)).toEqual(['archive.zip', 'hello.txt']);
	expect((await fetchFrom(copy, copyUrl, 'hello.txt')).text).toBe('hello again');
	await copy.close();
});

test('an asset can be deleted, and is no longer served', async () => {
	await pageA.evaluate(() => webstrate.deleteAsset('after-tag.txt'));
	expect(await eventually(async () => !(await hasAsset(pageB, 'after-tag.txt')))).toBe(true);
	expect((await fetchFrom(pageB, url, 'after-tag.txt')).status).toBe(404);
});

test('a copy at HEAD does not carry over deleted assets', async () => {
	const id = await pageA.evaluate(async () => (await webstrate.copy({ openInNewTab: false })).documentId);
	const copyUrl = `${env.origin}/s/${id}/`;
	const copy = await env.openStrate(copyUrl, 'head-copy');
	expect(await assetNames(copy, copyUrl)).not.toContain('after-tag.txt');
	await copy.close();
});

test.fails('the first asset can be deleted too', async () => {
	const [first] = JSON.parse((await fetchFrom(pageA, url, '?assets')).text);
	await pageA.evaluate((name) => webstrate.deleteAsset(name), first.fileName);
	expect(await eventually(async () => !(await hasAsset(pageB, first.fileName)))).toBe(true);
});
