'use strict';

// Port of Webstrates tests/functional-tests/5-dom-restructuring-batches.mjs (issue #117): an
// editor restructures the DOM within ONE mutation batch (moves nodes through detached
// intermediates, empties text nodes, inserts replacements). Upstream's op creator dropped or
// mis-pathed ops and silently desynced the DOM from the document. MyWebstrates shares that op
// creator and saves each batch as one change.
//
// After the restructuring the other page used to get an empty <span> (also on main): the emptied
// text node was left out of the inserted subtree (coreJsonML.addChildren dropped '' children), so
// the document's paths no longer matched the DOM, and the edits that followed were lost too.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
	await pageA.evaluate(() => (document.body.innerHTML = ''));
	expect(await waitForFunction(pageB, () => document.body.innerHTML === '', 5000)).toBe(true);
});

afterAll(async () => {
	await env?.stop();
});

test('sets up a list whose item contains a span with text', async () => {
	await pageA.evaluate(() => {
		const ul = document.createElement('ul');
		ul.id = 'ulx';
		const li = document.createElement('li');
		li.id = 'lix';
		const span = document.createElement('span');
		span.id = 'spanx';
		span.appendChild(document.createTextNode('TEXT'));
		li.appendChild(span);
		ul.appendChild(li);
		document.body.appendChild(ul);
	});
	const hasText = () => document.getElementById('spanx')?.textContent === 'TEXT';
	expect(await waitForFunction(pageA, hasText, 5000)).toBe(true);
	expect(await waitForFunction(pageB, hasText, 5000)).toBe(true);
});

test('restructures the DOM in one batch the way editors do (issue #117 sequence)', async () => {
	// CKEditor's list exit, in one synchronous block (one MutationObserver batch).
	await pageA.evaluate(() => {
		const span = document.getElementById('spanx');
		const li = document.getElementById('lix');
		const ul = document.getElementById('ulx');
		const t = span.firstChild;
		const p = document.createElement('p');
		p.appendChild(span); // move via detached intermediate
		ul.after(p); // insert the restructured subtree
		li.remove(); // leave the list
		t.data = ''; // empty the original text node
		span.appendChild(document.createTextNode('TEXT')); // replace its content
	});
	const restructured = () => {
		const span = document.getElementById('spanx');
		return span && span.textContent === 'TEXT' && span.childNodes.length === 2;
	};
	expect(await waitForFunction(pageA, restructured, 5000)).toBe(true);
	expect(await waitForFunction(pageB, restructured, 5000)).toBe(true);
	// The emptied text node is part of the document, so later edits on it can be translated.
	expect(await pageB.evaluate(() => document.getElementById('spanx').childNodes[0].data)).toBe('');
	expect(await pageB.evaluate(() => document.body.innerHTML)).toBe(await pageA.evaluate(() => document.body.innerHTML));
});

test('keeps editing the restructured text node in sync', async () => {
	await pageA.evaluate(() => (document.getElementById('spanx').lastChild.data += 'a'));
	expect(await waitForFunction(pageB, () => document.getElementById('spanx')?.textContent === 'TEXTa', 5000)).toBe(true);
	expect(await pageA.evaluate(() => document.getElementById('spanx').textContent)).toBe('TEXTa');
});

test('survives a reload (the stored document is consistent)', async () => {
	await env.reloadStrate(pageA);
	expect(await waitForFunction(pageA, () => document.getElementById('spanx')?.textContent === 'TEXTa', 5000)).toBe(true);
});

test('supports typing into a text node that was empty when inserted', async () => {
	// Independent of the restructuring above (upstream continues on its span).
	await pageA.evaluate(() => {
		const span = document.createElement('span');
		span.id = 'spany';
		span.appendChild(document.createTextNode('TEXT'));
		document.body.appendChild(span);
	});
	expect(await waitForFunction(pageB, () => document.getElementById('spany')?.textContent === 'TEXT', 5000)).toBe(true);
	await pageA.evaluate(() => document.getElementById('spany').appendChild(document.createTextNode('')));
	expect(await waitForFunction(pageB, () => document.getElementById('spany')?.childNodes.length === 2, 5000)).toBe(true);
	await pageA.evaluate(() => (document.getElementById('spany').lastChild.data = 'b'));
	expect(await waitForFunction(pageB, () => document.getElementById('spany')?.textContent === 'TEXTb', 5000)).toBe(true);
	await env.reloadStrate(pageA);
	const persisted = () => {
		const span = document.getElementById('spany');
		return span && span.textContent === 'TEXTb' && span.childNodes.length === 2;
	};
	expect(await waitForFunction(pageA, persisted, 5000)).toBe(true);
});

test('never threw a client error while doing all of this', async () => {
	expect(env.pageErrors).toEqual([]);
});
