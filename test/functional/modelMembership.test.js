'use strict';

// Port of Webstrates tests/functional-tests/6-model-membership.mjs: the DOM, the PathTree and
// the JsonML document must agree about which nodes and attributes are part of the document.
// Upstream, comments containing "DOCTYPE" and processing instructions put a literal null into the
// document (breaking every later load), a __proto__ attribute silently vanished from the model,
// and DOM children of an iframe shifted the paths of everything after them.
//
// Known failures (test.fails, also on main with automerge-repo 2): after a comment containing
// "DOCTYPE" or a processing instruction, the content after it is missing once the page reloads.
// Upstream fixed this by treating such nodes as local-only (transient).
//
// Each case gets a fresh strate (upstream shares one), so one broken case does not fail the rest.

import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { startEnvironment, waitForFunction } from './harness.js';

let env, pageA, pageB;

beforeAll(async () => {
	env = await startEnvironment();
	await env.installServiceWorker();
});

afterAll(async () => {
	await env?.stop();
});

afterEach(async () => {
	await pageA?.close();
	await pageB?.close();
});

async function freshStrate() {
	const url = await env.newStrate();
	pageA = await env.openStrate(url, 'A');
	pageB = await env.openStrate(url, 'B');
	await pageA.evaluate(() => (document.body.innerHTML = ''));
	expect(await waitForFunction(pageB, () => document.body.innerHTML === '', 5000)).toBe(true);
	env.pageErrors.length = 0;
}

const hasText = (page, id, text) => waitForFunction(page, (i, t) => document.getElementById(i)?.textContent === t, 5000, id, text);

/**
 * Both pages show the same body, apart from what is local by design (comments, processing
 * instructions, iframe children, __proto__ attributes), and nothing threw. Attribute order may
 * differ between pages.
 */
async function expectPagesAgree() {
	const body = (page) =>
		page.evaluate(() => {
			const clone = document.body.cloneNode(true);
			for (const element of clone.querySelectorAll('*')) {
				const attributes = Array.from(element.attributes, (a) => [a.name, a.value]).sort(([a], [b]) => (a < b ? -1 : 1));
				for (const [name] of attributes) element.removeAttribute(name);
				for (const [name, value] of attributes) if (name !== '__proto__') element.setAttribute(name, value);
			}
			return clone.innerHTML.replace(/<!--.*?-->|<\?.*?>|<iframe[^>]*>.*?<\/iframe>/g, '');
		});
	expect(await body(pageB)).toBe(await body(pageA));
	expect(env.pageErrors).toEqual([]);
}

test('empty comments are part of the document', async () => {
	await freshStrate();
	await pageA.evaluate(() => document.body.appendChild(document.createComment('')));
	expect(
		await waitForFunction(pageB, () => Array.from(document.body.childNodes).some((n) => n.nodeType === Node.COMMENT_NODE && n.data === ''), 5000)
	).toBe(true);
	await expectPagesAgree();
});

test.fails('a comment containing "DOCTYPE" does not corrupt the document', async () => {
	await freshStrate();
	await pageA.evaluate(() => {
		document.body.appendChild(document.createComment(' DOCTYPE html PUBLIC x '));
		const div = document.createElement('div');
		div.id = 'after-doctype-comment';
		div.appendChild(document.createTextNode('alive'));
		document.body.appendChild(div);
	});
	expect(await hasText(pageB, 'after-doctype-comment', 'alive')).toBe(true);
	await env.reloadStrate(pageB);
	expect(await hasText(pageB, 'after-doctype-comment', 'alive')).toBe(true);
	await expectPagesAgree();
});

test.fails('a processing instruction does not corrupt the document either', async () => {
	await freshStrate();
	await pageA.evaluate(() => {
		document.body.appendChild(document.createProcessingInstruction('pit', 'pidata'));
		const div = document.createElement('div');
		div.id = 'after-pi';
		div.appendChild(document.createTextNode('still alive'));
		document.body.appendChild(div);
	});
	expect(await hasText(pageB, 'after-pi', 'still alive')).toBe(true);
	await env.reloadStrate(pageA);
	expect(await hasText(pageA, 'after-pi', 'still alive')).toBe(true);
	// Edits after the unserializable node keep syncing.
	await pageA.evaluate(() => (document.getElementById('after-pi').firstChild.data += '!'));
	expect(await hasText(pageB, 'after-pi', 'still alive!')).toBe(true);
	await expectPagesAgree();
});

test('a __proto__ attribute does not desync the document', async () => {
	await freshStrate();
	await pageA.evaluate(() => {
		const div = document.createElement('div');
		div.id = 'proto-div';
		div.setAttribute('__proto__', 'evil');
		div.setAttribute('data-kept', 'yes');
		document.body.appendChild(div);
	});
	expect(await waitForFunction(pageB, () => document.getElementById('proto-div')?.getAttribute('data-kept') === 'yes', 5000)).toBe(true);
	// Upstream makes it transient: the page keeps it, the document ignores it.
	expect(await pageB.evaluate(() => document.getElementById('proto-div').hasAttribute('__proto__'))).toBe(false);
	await pageA.evaluate(() => document.getElementById('proto-div').setAttribute('data-kept', 'edited'));
	expect(await waitForFunction(pageB, () => document.getElementById('proto-div')?.getAttribute('data-kept') === 'edited', 5000)).toBe(true);
	await expectPagesAgree();
});

test('DOM children of an iframe do not desync the document', async () => {
	await freshStrate();
	await pageA.evaluate(() => {
		const iframe = document.createElement('iframe');
		iframe.appendChild(document.createTextNode('never modeled'));
		document.body.appendChild(iframe);
		const div = document.createElement('div');
		div.id = 'after-iframe';
		div.appendChild(document.createTextNode('aligned'));
		document.body.appendChild(div);
	});
	expect(await hasText(pageB, 'after-iframe', 'aligned')).toBe(true);
	await pageA.evaluate(() => (document.getElementById('after-iframe').firstChild.data += '!'));
	expect(await hasText(pageB, 'after-iframe', 'aligned!')).toBe(true);
	await env.reloadStrate(pageB);
	expect(await hasText(pageB, 'after-iframe', 'aligned!')).toBe(true);
	await expectPagesAgree();
});
