'use strict';

// The databaseError / editingError events (webstrates/databaseErrors.js, report.md §3.4).

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
	await pageA.evaluate(() => {
		window.__databaseErrors = [];
		window.__editingErrors = [];
		webstrate.on('databaseError', (message, documentId) => window.__databaseErrors.push({ message, documentId }));
		webstrate.on('editingError', (type, parentElement) =>
			window.__editingErrors.push({ type, parent: parentElement?.tagName?.toLowerCase() }));
	});
});

afterAll(async () => {
	await env?.stop();
});

test('a failing data update fires databaseError and still throws to the caller', async () => {
	const thrown = await pageA.evaluate(() => {
		try {
			webstrate.updateData(() => {
				throw new Error('boom');
			});
			return null;
		} catch (error) {
			return error.message;
		}
	});
	expect(thrown).toBe('boom');
	const errors = await pageA.evaluate(() => window.__databaseErrors);
	expect(errors).toHaveLength(1);
	expect(errors[0].message).toBe('boom');
	expect(errors[0].documentId).toBe(await pageA.evaluate(() => automerge.contentHandle.documentId));
});

test('a DOM edit that cannot be saved fires editingError with the op type and parent element', async () => {
	await pageA.evaluate(() => {
		window.__databaseErrors.length = 0;
		// Make the next write to the content document fail while it is applied (the change is
		// rolled back), as a failing write would.
		const handle = automerge.contentHandle;
		const change = handle.change;
		handle.change = (changeFn) => {
			handle.change = change;
			return change.call(handle, (doc) => {
				changeFn(doc);
				throw new Error('simulated write failure');
			});
		};
		document.body.appendChild(document.createElement('section'));
	});
	expect(await waitForFunction(pageA, () => window.__editingErrors.length > 0)).toBe(true);
	expect(await pageA.evaluate(() => window.__editingErrors)).toEqual([{ type: 'li', parent: 'body' }]);
	expect(await pageA.evaluate(() => window.__databaseErrors.map((e) => e.message))).toEqual(['simulated write failure']);
	// The unsaved element never reaches the other page.
	expect(await waitForFunction(pageB, () => document.querySelector('section'))).toBe(false);
});

test('follow-on failures after a failed DOM write are reported too', async () => {
	// The unsaved <section> is still in the page's DOM but not in the document, so the next op's
	// path is off by one and fails as well.
	await pageA.evaluate(() => {
		window.__databaseErrors.length = 0;
		document.body.appendChild(document.createElement('article'));
	});
	expect(await waitForFunction(pageA, () => window.__databaseErrors.length > 0)).toBe(true);
	expect(await pageA.evaluate(() => window.__databaseErrors[0].message)).toMatch(/out of bounds/);
});

// Known limitation: after a failed DOM write the page's DOM and the document diverge and the page
// does not recover (it needs re-populating from the document). test.fails keeps the suite green;
// it starts failing once recovery exists. See MIGRATION.md (write failures).
test.fails('edits work again after a failed write', async () => {
	await pageA.evaluate(() => document.body.appendChild(document.createElement('aside')));
	expect(await waitForFunction(pageB, () => document.querySelector('aside'))).toBe(true);
});
