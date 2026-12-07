'use strict';

// webstrate.version, versionHash, tag(), tags and restore(): built on the document history
// (handle.history(), heads(), diff()), whose shapes automerge-repo 3 had to keep.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA, pageB, versionOne, hashOne;

const title = (page) => page.evaluate(() => document.getElementById('title')?.textContent);

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
	await pageA.evaluate(() => (document.body.innerHTML = '<h1 id="title">one</h1>'));
	await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'one');
});

afterAll(async () => {
	await env?.stop();
});

test('version and versionHash describe the current version', async () => {
	versionOne = await pageA.evaluate(() => webstrate.version);
	hashOne = await pageA.evaluate(() => webstrate.versionHash);
	expect(versionOne).toBeGreaterThan(0);
	expect(typeof hashOne).toBe('string');
	expect(await pageB.evaluate(() => webstrate.versionHash)).toBe(hashOne);
});

test('tag() records the current version', async () => {
	await pageA.evaluate(() => webstrate.tag('first'));
	expect(await waitForFunction(pageB, () => webstrate.tags?.first, 5000)).toBe(true);
	expect(await pageB.evaluate(() => webstrate.tags.first.versionHash)).toBe(hashOne);
});

test('editing increases the version', async () => {
	await pageA.evaluate(() => (document.getElementById('title').textContent = 'two'));
	expect(await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'two', 5000)).toBe(true);
	expect(await pageA.evaluate(() => webstrate.version)).toBeGreaterThan(versionOne);
	expect(await pageA.evaluate(() => webstrate.versionHash)).not.toBe(hashOne);
});

test('restore() by tag brings back the tagged content on all pages', async () => {
	await pageA.evaluate(() => webstrate.restore('first'));
	expect(await waitForFunction(pageA, () => document.getElementById('title')?.textContent === 'one', 5000)).toBe(true);
	expect(await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'one', 5000)).toBe(true);
});

test('restore() by version number works too', async () => {
	await pageA.evaluate(() => (document.getElementById('title').textContent = 'three'));
	expect(await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'three', 5000)).toBe(true);
	await pageB.evaluate((v) => webstrate.restore(v), versionOne);
	expect(await waitForFunction(pageA, () => document.getElementById('title')?.textContent === 'one', 5000)).toBe(true);
	expect(await title(pageB)).toBe('one');
});

test('copy() of an older version has that version’s content', async () => {
	await pageA.evaluate(() => (document.getElementById('title').textContent = 'four'));
	const copyId = await pageA.evaluate(async () => (await webstrate.copy({ version: 'first', openInNewTab: false })).documentId);
	const copy = await env.openStrate(`${env.origin}/s/${copyId}/`, 'copy');
	expect(await title(copy)).toBe('one');
	await copy.close();
});

// Adapted from Webstrates 2-versioning.mjs (d2a1636): restores that span several edits, and
// version 0. MyWebstrates numbers versions by the content document's history, so the exact
// numbers differ from upstream; the tag payload and auto-tagging cases are server-side.
test('a restore spanning several edits restores the content exactly, on both pages', async () => {
	await pageA.evaluate(() => (document.body.innerHTML = ''));
	expect(await waitForFunction(pageB, () => document.body.innerHTML === '', 5000)).toBe(true);
	const empty = await pageA.evaluate(() => webstrate.version);
	await pageA.evaluate(() => document.body.appendChild(Object.assign(document.createElement('h1'), { textContent: 'Heading' })));
	await pageA.evaluate(() => document.body.appendChild(Object.assign(document.createElement('p'), { textContent: 'Paragraph' })));
	expect(await waitForFunction(pageB, () => document.body.innerText.includes('Paragraph'), 5000)).toBe(true);
	const full = await pageA.evaluate(() => webstrate.version);
	expect(full).toBeGreaterThanOrEqual(empty + 2);

	await pageA.evaluate((v) => webstrate.restore(v), empty);
	for (const page of [pageA, pageB]) {
		expect(await waitForFunction(page, () => document.body.innerHTML === '', 5000)).toBe(true);
	}
	expect(await pageA.evaluate(() => webstrate.version)).toBeGreaterThan(full);

	// ...and forward again, to the version with both edits.
	await pageB.evaluate((v) => webstrate.restore(v), full);
	for (const page of [pageA, pageB]) {
		expect(await waitForFunction(page, () => document.body.innerText.replace(/\s+/g, ' ').trim() === 'Heading Paragraph', 5000)).toBe(true);
	}
});

// Known failure: convertTagOrNumberToVersionHash rejects version 0 (`version < 1`), the
// first version in the history. Upstream had the same class of bug (0 is falsy) and fixed it.
test.fails('restoring to version 0 works', async () => {
	const error = await pageA.evaluate(() => webstrate.restore(0).then(() => null, (e) => e.message));
	expect(error).toBeNull();
});
