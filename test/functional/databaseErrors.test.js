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

// After a failed DOM write the page brings its DOM back in line with the document
// (webstrates/coreResync.js): the unsaved edit is dropped, everything else is kept as it is.
test('the page recovers: the unsaved element is gone and the DOM matches the other page', async () => {
	expect(await waitForFunction(pageA, () => !document.querySelector('section'), 5000)).toBe(true);
	expect(await pageA.evaluate(() => document.body.innerHTML)).toBe(await pageB.evaluate(() => document.body.innerHTML));
});

test('edits work again after a failed write', async () => {
	await pageA.evaluate(() => {
		window.__databaseErrors.length = 0;
		document.body.appendChild(document.createElement('article'));
		document.body.appendChild(document.createElement('aside'));
	});
	expect(await waitForFunction(pageB, () => document.querySelector('article + aside'))).toBe(true);
	expect(await pageA.evaluate(() => window.__databaseErrors)).toEqual([]);
});

/** Makes the next write to the content document fail (and roll back) on a page. */
const failNextWrite = (page) =>
	page.evaluate(() => {
		const handle = automerge.contentHandle;
		const change = handle.change;
		handle.change = (changeFn) => {
			handle.change = change;
			return change.call(handle, (doc) => {
				changeFn(doc);
				throw new Error('simulated write failure');
			});
		};
	});

test('recovering keeps the nodes it can: their state, listeners and transient children survive', async () => {
	await pageA.evaluate(() => {
		document.body.insertAdjacentHTML('beforeend', '<div id="keeper"><p id="kept">kept <b>text</b></p></div>');
	});
	expect(await waitForFunction(pageB, () => document.getElementById('kept'))).toBe(true);
	await pageA.evaluate(() => {
		const kept = document.getElementById('kept');
		kept.__state = 'still here';
		kept.addEventListener('ping', () => (kept.__pinged = true));
		kept.appendChild(document.createElement('transient')).textContent = 'local only';
	});
	await failNextWrite(pageA);
	await pageA.evaluate(() => {
		// One delivery: a new element, an attribute and a text change, all lost together.
		document.getElementById('keeper').appendChild(document.createElement('nav'));
		document.getElementById('keeper').setAttribute('data-unsaved', 'yes');
		document.querySelector('#kept b').firstChild.data = 'changed';
	});
	expect(await waitForFunction(pageA, () => !document.querySelector('nav')
		&& !document.getElementById('keeper').hasAttribute('data-unsaved')
		&& document.querySelector('#kept b').textContent === 'text', 5000)).toBe(true);
	expect(await pageA.evaluate(() => {
		const kept = document.getElementById('kept');
		kept.dispatchEvent(new Event('ping'));
		return { state: kept.__state, pinged: kept.__pinged, transient: kept.querySelector('transient')?.textContent };
	})).toEqual({ state: 'still here', pinged: true, transient: 'local only' });
	// And it keeps syncing both ways.
	await pageA.evaluate(() => (document.querySelector('#kept b').firstChild.data = 'synced'));
	expect(await waitForFunction(pageB, () => document.querySelector('#kept b')?.textContent === 'synced')).toBe(true);
	await pageB.evaluate(() => document.getElementById('keeper').setAttribute('data-from-b', '1'));
	expect(await waitForFunction(pageA, () => document.getElementById('keeper').getAttribute('data-from-b') === '1')).toBe(true);
});

test('after recovering, the page and a reload agree', async () => {
	// The body as a tree with sorted attributes (a reload may order attributes differently).
	const snapshot = (page) => page.evaluate(() => {
		const walk = (node) => node.nodeType !== Node.ELEMENT_NODE ? node.data
			: [node.tagName, Array.from(node.attributes).map((a) => `${a.name}=${a.value}`).sort(),
				Array.from(node.childNodes).filter((c) => c.nodeName !== 'TRANSIENT').map(walk)];
		return walk(document.body);
	});
	const before = await snapshot(pageA);
	await env.reloadStrate(pageA);
	expect(await snapshot(pageA)).toEqual(before);
});
