'use strict';

// webstrate.copy(), clone() and archiveHistory(): the paths that create new documents.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA;

beforeAll(async () => {
	({ env, pageA } = await twoPagesOnNewStrate());
	await pageA.evaluate(() => (document.body.innerHTML = '<p id="marker">original</p>'));
	await pageA.evaluate(() => webstrate.data.setItem('answer', 42));
});

afterAll(async () => {
	await env?.stop();
});

const bodyOf = (page) => page.evaluate(() => document.body.innerHTML);

test('copy() creates a new strate with the same content and data', async () => {
	const copyId = await pageA.evaluate(async () => (await webstrate.copy({ openInNewTab: false })).documentId);
	expect(copyId).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
	const copy = await env.openStrate(`${env.origin}/s/${copyId}/`, 'copy');
	expect(await bodyOf(copy)).toBe(await bodyOf(pageA));
	expect(await copy.evaluate(() => webstrate.data.getItem('answer'))).toBe(42);

	// The copy is independent of the original.
	await copy.evaluate(() => (document.getElementById('marker').textContent = 'changed in copy'));
	expect(await waitForFunction(pageA, () => document.getElementById('marker').textContent === 'changed in copy')).toBe(false);
	await copy.close();
});

test('clone() creates a new strate with the same content and history', async () => {
	const versionBefore = await pageA.evaluate(() => webstrate.version);
	const cloneId = await pageA.evaluate(async () => (await webstrate.clone({ openInNewTab: false })).documentId);
	const clone = await env.openStrate(`${env.origin}/s/${cloneId}/`, 'clone');
	expect(await bodyOf(clone)).toBe(await bodyOf(pageA));
	expect(await clone.evaluate(() => webstrate.version)).toBe(versionBefore);
	await clone.close();
});

test('archiveHistory() keeps the content and starts a fresh content document', async () => {
	const contentIdBefore = await pageA.evaluate(() => automerge.contentHandle.documentId);
	const bodyBefore = await bodyOf(pageA);
	pageA.once('dialog', (dialog) => dialog.accept());
	await pageA.evaluate(() => webstrate.archiveHistory());
	// archiveHistory reloads the page after five seconds.
	await pageA.waitForNavigation({ waitUntil: 'networkidle0', timeout: 15000 });
	expect(await waitForFunction(pageA, () => window.webstrate && window.webstrate.loaded, 20000)).toBe(true);
	expect(await pageA.evaluate(() => automerge.contentHandle.documentId)).not.toBe(contentIdBefore);
	expect(await bodyOf(pageA)).toBe(bodyBefore);
}, 30000);
