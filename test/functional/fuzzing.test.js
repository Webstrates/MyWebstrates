'use strict';

// Port of the client-facing parts of Webstrates tests/functional-tests/5-fuzzing.mjs (the
// websocket and `wa` parts are about the Webstrates server). Upstream checks that the server
// survives; here the other page, the service worker and reloads must keep working.
//
// 1. DOM manipulation and events at the edge of what the DOM allows, made on one page.
// 2. Documents no browser can produce (non-string attribute values and text nodes, odd tag and
//    attribute names, documents that are not JsonML), written straight into the Automerge
//    document, as any peer can.
//
// A non-string attribute value or text node in the document used to break the strate (also on
// main): applying it threw (value.replace is not a function), the writer's later DOM edits were
// no longer saved, other pages got nothing more, and the strate did not load again. Any peer can
// write such a document. Such values are now shown as text (objects as JSON).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { SAFARI, sleep, startEnvironment, waitForFunction } from './harness.js';

let env;

beforeAll(async () => {
	env = await startEnvironment();
	await env.installServiceWorker();
});

afterAll(async () => {
	await env?.stop();
});

async function twoPages() {
	const url = await env.newStrate();
	const pageA = await env.openStrate(url, 'A');
	const pageB = await env.openStrate(url, 'B');
	return { url, pageA, pageB };
}

/** Edits on `from` still reach `to`. */
async function stillSyncs(from, to) {
	const marker = `marker-${Math.random().toString(36).slice(2)}`;
	await from.evaluate((m) => document.body.appendChild(Object.assign(document.createElement('p'), { id: m })), marker);
	return waitForFunction(to, (m) => document.getElementById(m), 10000, marker);
}

describe('DOM manipulation and events (real browser)', () => {
	let pageA, pageB;

	beforeAll(async () => {
		({ pageA, pageB } = await twoPages());
		env.pageErrors.length = 0;
	});

	test('an attribute-name storm over the ASCII range syncs what the DOM can hold', async () => {
		const accepted = await pageA.evaluate(() => {
			const element = document.createElement('div');
			element.id = 'ascii-storm';
			document.body.appendChild(element);
			let count = 0;
			for (let code = 1; code < 128; code++) {
				try {
					element.setAttribute(String.fromCharCode(code), 'v' + code);
					count++;
				} catch (error) {
					// The DOM refuses whitespace, /, =, >.
				}
			}
			return count;
		});
		expect(accepted).toBeGreaterThan(100);
		expect(await waitForFunction(pageB, () => document.getElementById('ascii-storm'), 5000)).toBe(true);
		await sleep(1000);
		const synced = await pageB.evaluate(() => {
			const element = document.getElementById('ascii-storm');
			const letters = [];
			for (let code = 97; code <= 122; code++) letters.push(element.getAttribute(String.fromCharCode(code)));
			return { letters: letters.filter((v) => v?.startsWith('v')).length, colon: element.getAttribute(':'), underscore: element.getAttribute('_') };
		});
		// Names outside [:A-Z_a-z][-._:0-9a-zA-Z] are sanitized to '_', so '_' holds one of them.
		expect(synced.letters).toBe(26);
		expect(synced.colon).toBe('v58');
		expect(synced.underscore).toMatch(/^v\d+$/);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	});

	test('attribute values over the unicode edge sync with full fidelity', async () => {
		const value = await pageA.evaluate(() => {
			const element = document.createElement('div');
			element.id = 'value-storm';
			document.body.appendChild(element);
			const chunks = [];
			for (let code = 1; code < 0x300; code++) chunks.push(String.fromCodePoint(code));
			for (const code of [0x2028, 0x2029, 0xfeff, 0x200b, 0x200d, 0x200e, 0x200f, 0x202a, 0x202e, 0x1f600, 0x10ffff]) {
				chunks.push(String.fromCodePoint(code));
			}
			element.setAttribute('kitchen-sink', chunks.join(''));
			element.setAttribute('entities', '&<>"\'`\\');
			return element.getAttribute('kitchen-sink');
		});
		expect(await waitForFunction(pageB, () => document.getElementById('value-storm')?.hasAttribute('entities'), 5000)).toBe(true);
		expect(await pageB.evaluate(() => document.getElementById('value-storm').getAttribute('kitchen-sink'))).toBe(value);
		expect(await pageB.evaluate(() => document.getElementById('value-storm').getAttribute('entities'))).toBe('&<>"\'`\\');
	});

	test('lone surrogates in attribute values do not break syncing', async () => {
		// Legal in JS strings, not representable in UTF-8 (which Automerge stores).
		await pageA.evaluate(() => {
			const element = document.createElement('div');
			element.id = 'surrogates';
			element.setAttribute('lone', 'a\uD800b\uDC00c');
			document.body.appendChild(element);
		});
		expect(await waitForFunction(pageB, () => document.getElementById('surrogates'), 5000)).toBe(true);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	});

	test('element names at the edge of what createElement accepts', async () => {
		const created = await pageA.evaluate(() => {
			const names = ['', 'a b', 'a/b', 'a\\b', 'a<b', 'a>b', '<a>', '1abc', '-abc', 'ab:cd', 'ab::cd', ':ab', 'AB', 'ÅÄÖ', '日本語',
				'a\nb', 'a\tb', 'x'.repeat(1000), 'onerror', 'onclick', 'DIV', 'div'.repeat(200)];
			const holder = document.createElement('section');
			holder.id = 'names';
			document.body.appendChild(holder);
			let count = 0;
			for (const name of names) {
				try {
					holder.appendChild(document.createElement(name));
					count++;
				} catch (error) {
					// InvalidCharacterError
				}
			}
			return count;
		});
		expect(created).toBeGreaterThan(5);
		expect(await waitForFunction(pageB, (n) => document.getElementById('names')?.children.length === n, 5000, created)).toBe(true);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	});

	// Slow, also with automerge-repo 2. To reach the other page: 600 deep ~7.5 s in Chrome,
	// ~17 s in Firefox (200 deep: ~1 s); 2000 wide ~6 s in Chrome, ~10.5 s in Firefox. Built in one
	// go, the two take far longer than apart (32 s in Chrome).
	test('a deep DOM tree', async () => {
		await pageA.evaluate(() => {
			let parent = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'deep-tree' }));
			for (let depth = 0; depth < 600; depth++) parent = parent.appendChild(document.createElement('div'));
		});
		const depthOnB = () => {
			let element = document.getElementById('deep-tree');
			let depth = 0;
			while (element?.firstElementChild) (element = element.firstElementChild), depth++;
			return depth === 600;
		};
		expect(await waitForFunction(pageB, depthOnB, 60000)).toBe(true);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	}, 90000);

	test('a wide DOM tree', async () => {
		await pageA.evaluate(() => {
			const wide = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'wide-tree' }));
			for (let i = 0; i < 2000; i++) wide.appendChild(document.createElement('span'));
		});
		expect(await waitForFunction(pageB, () => document.getElementById('wide-tree')?.children.length === 2000, 60000)).toBe(true);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	}, 90000);

	test('event dispatch storms', async () => {
		const dispatched = await pageA.evaluate(() => {
			const types = ['click', 'dblclick', 'mousedown', 'mouseup', 'input', 'keydown', 'keypress', 'keyup', 'focus', 'blur', 'change',
				'submit', 'wheel', 'contextmenu', 'dragstart', 'beforeinput', 'selectionchange', 'transitionend', 'weird-custom-event-🐦', 'x'.repeat(300)];
			let count = 0;
			for (const type of types) {
				document.body.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
				count++;
			}
			document.body.dispatchEvent(new CustomEvent('huge-detail', { detail: { x: 'y'.repeat(100000) } }));
			document.body.dispatchEvent(new KeyboardEvent('kbd', { key: '', keyCode: 0x10ffff }));
			document.body.dispatchEvent(new UIEvent('ui', { detail: Infinity }));
			document.body.dispatchEvent(new FocusEvent('focus', { relatedTarget: document.documentElement }));
			return count + 4;
		});
		expect(dispatched).toBe(24);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	});

	test('rapid attribute churn ends on the last value on both pages', async () => {
		const last = await pageA.evaluate(async () => {
			const element = document.createElement('div');
			element.id = 'churn';
			document.body.appendChild(element);
			for (let i = 0; i < 500; i++) {
				element.setAttribute('data-i', String(i));
				element.setAttribute('class', i % 2 ? 'a' : 'b');
				if (i % 100 === 0) element.setAttribute('data-critical', 'c' + i);
			}
			await new Promise((resolve) => setTimeout(resolve, 300));
			return [element.getAttribute('data-i'), element.getAttribute('class'), element.getAttribute('data-critical')];
		});
		expect(last).toEqual(['499', 'a', 'c400']);
		const sameOnB = (expected) => {
			const element = document.getElementById('churn');
			return element && [element.getAttribute('data-i'), element.getAttribute('class'), element.getAttribute('data-critical')].join() === expected;
		};
		expect(await waitForFunction(pageB, sameOnB, 5000, last.join())).toBe(true);
	});

	test('document structure surgery (title, documentElement, head)', async () => {
		const results = await pageA.evaluate(() => {
			const out = {};
			const attempt = (label, fn) => {
				try {
					fn();
					out[label] = 'ok';
				} catch (error) {
					out[label] = error.name;
				}
			};
			attempt('title', () => (document.title = 'fuzz–🐦-<title>injected</title>'));
			attempt('documentElement-attr', () => document.documentElement.setAttribute('data-fuzz', 'x"y=z'));
			attempt('head-text', () => document.head.appendChild(document.createTextNode('headtext')));
			attempt('body-attr', () => document.body.setAttribute('data-fuzz', '\0nul'));
			attempt('comment', () => document.body.appendChild(document.createComment('<!-- not a comment -->')));
			attempt('processing-instruction', () => document.createProcessingInstruction('xml', 'version="1.0"'));
			return out;
		});
		expect(results.title).toBe('ok');
		expect(await waitForFunction(pageB, () => document.title === 'fuzz–🐦-<title>injected</title>', 5000)).toBe(true);
		expect(await waitForFunction(pageB, () => document.documentElement.getAttribute('data-fuzz') === 'x"y=z', 5000)).toBe(true);
		expect(await waitForFunction(pageB, () => document.body.getAttribute('data-fuzz') === '\0nul', 5000)).toBe(true);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	});

	test('after all of this, both pages agree, survive a reload and nothing threw', async () => {
		await sleep(1000);
		const snapshot = (page) =>
			page.evaluate(() => ({ elements: document.body.getElementsByTagName('*').length, text: document.body.textContent.length, title: document.title }));
		expect(await snapshot(pageB)).toEqual(await snapshot(pageA));
		await env.reloadStrate(pageB);
		expect(await snapshot(pageB)).toEqual(await snapshot(pageA));
		expect(await stillSyncs(pageB, pageA)).toBe(true);
		expect(env.pageErrors).toEqual([]);
	}, 60000);
});

describe('documents no browser can produce', () => {
	let url, pageA, pageB;

	// A fresh strate per case, so one broken case does not fail the rest.
	beforeEach(async () => {
		({ url, pageA, pageB } = await twoPages());
		await pageA.evaluate(() => (document.body.innerHTML = '<div id="root">seed</div>'));
		expect(await waitForFunction(pageB, () => document.getElementById('root'), 5000)).toBe(true);
		env.pageErrors.length = 0;
	});

	afterEach(async () => {
		await pageA.close();
		await pageB.close();
	});

	/** Changes the content document directly, as another peer could, on page A. */
	const writeRaw = (page, fn) =>
		page.evaluate((source) => {
			const change = (0, eval)(`(${source})`);
			automerge.contentHandle.change((doc) => {
				const html = doc.dom;
				const body = html.find((child) => Array.isArray(child) && child[0] === 'body');
				const root = body.find((child) => Array.isArray(child) && child[1]?.id === 'root');
				change({ doc, body, root });
			});
		}, fn.toString());

	/** Page B is still alive: it gets later edits and loads again. */
	async function pageBSurvives() {
		expect(await stillSyncs(pageA, pageB)).toBe(true);
		await env.reloadStrate(pageB);
		expect(await stillSyncs(pageA, pageB)).toBe(true);
	}

	test('attribute values of every JSON type (the DOM only has strings)', async () => {
		await writeRaw(pageA, ({ root }) => {
			Object.assign(root[1], { 'number-value': 42, 'object-value': { deep: ['er'] }, 'array-value': [1, 2, 3], 'null-value': null,
				'false-value': false, 'true-value': true });
		});
		await sleep(1000);
		await pageBSurvives();
	});

	test('non-string attribute values are shown as strings', async () => {
		await writeRaw(pageA, ({ root }) => (root[1]['late-number'] = 7));
		expect(await waitForFunction(pageB, () => document.getElementById('root')?.getAttribute('late-number') === '7', 5000)).toBe(true);
	});

	test('attribute names from the whole ASCII range and beyond', async () => {
		await writeRaw(pageA, ({ root }) => {
			const names = [];
			for (let code = 1; code < 128; code++) names.push(String.fromCharCode(code));
			names.push('quote"attr', 'newline\nattr', 'equal=attr', 'less<attr', 'slash/attr', 'back\\slash', 'nul\0byte', 'emoji🦄attr',
				'tab\tattr', 'colon:attr', 'CAPS-attr', 'x'.repeat(1000));
			names.forEach((name, index) => (root[1][name] = 'v' + index));
		});
		await sleep(1000);
		await pageBSurvives();
	});

	test('tag names no HTML parser would produce', async () => {
		await writeRaw(pageA, ({ body }) => {
			const tags = ['img onerror=alert(1) src=x', '#comment', '!', '#cdata-section', 'HTML', 'ÅÄÖ', '日本語', 'a:b:c', '\0null-tag', 'tab\ttag', 'x'.repeat(500)];
			tags.forEach((tag, index) => body.push([tag, { id: `odd-${index}` }, `content-${index}`]));
		});
		await sleep(1000);
		// Whatever the page made of the odd tag names, none of them may run code.
		expect(await pageB.evaluate(() => document.querySelectorAll('img').length)).toBe(0);
		await pageBSurvives();
	});

	test('text nodes that are not strings', async () => {
		await writeRaw(pageA, ({ root }) => {
			for (const value of [7, 42.5, null, false, { toString: 'nope' }, ['nested']]) root.push(value);
		});
		await sleep(1000);
		await pageBSurvives();
	});

	// Not in Safari: the page that writes a bare number as the document (case 'number') never
	// finishes its script there (report.md Part 5, open).
	test.skipIf(SAFARI)('documents that are not JsonML do not take the service worker down', async () => {
		const cases = { string: 'just a string', number: 42, object: { plain: true }, 'attrs-is-number': ['html', 5], 'no-attrs': ['html'],
			headless: ['html', {}, ['body']], 'text root child': ['html', {}, 'raw text', ['body', {}, 'more']] };
		for (const [label, dom] of Object.entries(cases)) {
			const strateUrl = await env.newStrate();
			const writer = await env.openStrate(strateUrl, `writer-${label}`);
			await writer.evaluate((d) => automerge.contentHandle.change((doc) => (doc.dom = d)), dom);
			await sleep(500);
			await writer.close();
			const reader = await env.newPage(`reader-${label}`);
			await reader.goto(strateUrl);
			await sleep(2000);
			await reader.close();
		}
		// Normal strates keep working.
		await pageBSurvives();
		const page = await env.openStrate(url, 'after');
		expect(await page.evaluate(() => document.getElementById('root') !== null)).toBe(true);
		await page.close();
	}, 120000);
});
