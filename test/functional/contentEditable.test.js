'use strict';

// Real contentEditable editing (report.md §3.7): key presses, clicks and selections go through the
// browser's own editing code, which produces the hardest mutation sequences (node splits and merges,
// wrapping in formatting elements, pasted fragments, undo). Every check compares the editor on all
// pages, with sorted attributes, and finally on a freshly loaded page.
//
// The random parts are seeded. A failure prints the seed and the steps; replay it with
//   MWS_TEST_SEED=<seed> npm run test:functional -- contentEditable
// MWS_TEST_STEPS sets the number of random steps (default 120).

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { FIREFOX, SAFARI, sleep, startEnvironment, waitForFunction } from './harness.js';

const SEED = Number(process.env.MWS_TEST_SEED ?? Math.floor(Math.random() * 2 ** 31));
const STEPS = Number(process.env.MWS_TEST_STEPS ?? 120);
const ROUNDS = Math.ceil(STEPS / 4);

let env, url, pageA, pageB;

beforeAll(async () => {
	env = await startEnvironment();
	await env.installServiceWorker();
	url = await env.newStrate();
	pageA = await env.openStrate(url, 'A');
	pageB = await env.openStrate(url, 'B');
	for (const page of [pageA, pageB]) {
		await page.evaluate(() => {
			window.__errors = [];
			webstrate.on('databaseError', (message) => window.__errors.push(`databaseError: ${message}`));
			webstrate.on('editingError', (type) => window.__errors.push(`editingError: ${type}`));
		});
	}
});

afterAll(async () => {
	await env?.stop();
});

/** The editor as a tree with sorted attributes (a reload may order attributes differently). */
const snapshot = (page) =>
	page.evaluate(() => {
		const walk = (node) => node.nodeType === Node.ELEMENT_NODE
			? [node.tagName, Array.from(node.attributes).map((a) => `${a.name}=${a.value}`).sort(), Array.from(node.childNodes).map(walk)]
			: [node.nodeName, node.data];
		const editor = document.getElementById('editor');
		return editor ? walk(editor) : null;
	});

const editorText = (page) => page.evaluate(() => document.getElementById('editor')?.innerText);

/** Waits until both pages show the same editor; returns the snapshots if they do not. */
async function converged(timeout = 5000) {
	const start = Date.now();
	let a, b;
	do {
		[a, b] = await Promise.all([snapshot(pageA), snapshot(pageB)]);
		if (JSON.stringify(a) === JSON.stringify(b)) return null;
		await sleep(100);
	} while (Date.now() - start < timeout);
	return { a, b };
}

/** JSON with non-ASCII characters escaped, so invisible differences (e.g. U+00A0) show. */
const visible = (value) => JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

async function expectConverged(context = '') {
	const difference = await converged();
	if (difference) throw new Error(`Pages differ ${context}\nA: ${visible(difference.a)}\nB: ${visible(difference.b)}`);
}

async function setEditor(html) {
	await pageA.evaluate((h) => {
		if (!document.getElementById('editor')) document.body.innerHTML = '<div id="editor" contenteditable="true"></div>';
		document.getElementById('editor').innerHTML = h;
	}, html);
	await expectConverged('after setting the editor');
}

/**
 * Puts the caret (or a selection) at a text position on a page: the n-th text node in the editor,
 * at an offset ('end' for its end).
 */
const placeCaret = (page, [node, offset], focus) =>
	page.evaluate((start, end) => {
		const editor = document.getElementById('editor');
		const texts = [];
		const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
		while (walker.nextNode()) texts.push(walker.currentNode);
		const point = ([index, offset]) => {
			const text = texts[Math.min(index, texts.length - 1)];
			let at = offset === 'end' ? text.length : Math.min(offset, text.length);
			// Not between the halves of a surrogate pair (e.g. an emoji): no user can put the caret
			// there, and the lone surrogates typing there leaves cannot be stored (they become U+FFFD).
			const code = text.data.charCodeAt(at);
			if (at > 0 && code >= 0xdc00 && code <= 0xdfff) at--;
			return [text, at];
		};
		editor.focus();
		const range = document.createRange();
		range.setStart(...point(start));
		range.setEnd(...point(end ?? start));
		const selection = getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
	}, [node, offset], focus ?? null);

async function on(page, action) {
	await page.bringToFront();
	await action(page);
}

describe('editing operations', () => {
	beforeAll(async () => {
		await pageA.evaluate(() => {
			document.body.innerHTML = '<div id="editor" contenteditable="true"><p>Hello world</p><p>Second line</p></div>';
		});
		expect(await waitForFunction(pageB, () => document.getElementById('editor'), 5000)).toBe(true);
	});

	test('typing in the middle of a word', async () => {
		await on(pageA, async (page) => {
			await placeCaret(page, [0, 5]);
			await page.keyboard.type(', dear');
		});
		await expectConverged();
		expect(await editorText(pageB)).toMatch(/^Hello, dear world/);
	});

	test('Enter splits a paragraph, Backspace at its start merges it again', async () => {
		await setEditor('<p>Hello world</p><p>Second line</p>');
		await on(pageA, async (page) => {
			await placeCaret(page, [0, 5]);
			await page.keyboard.press('Enter');
		});
		await expectConverged('after Enter');
		expect(await pageB.evaluate(() => document.querySelectorAll('#editor p').length)).toBe(3);
		await on(pageB, async (page) => {
			await placeCaret(page, [1, 0]);
			await page.keyboard.press('Backspace');
		});
		await expectConverged('after Backspace');
		expect(await pageA.evaluate(() => document.querySelector('#editor p').textContent)).toBe('Hello world');
	});

	test('Delete at the end of a paragraph pulls the next one in', async () => {
		await setEditor('<p>first</p><p><b>bold</b> second</p>');
		await on(pageA, async (page) => {
			await placeCaret(page, [0, 'end']);
			await page.keyboard.press('Delete');
		});
		await expectConverged();
		expect(await pageB.evaluate(() => document.querySelectorAll('#editor p').length)).toBe(1);
	});

	test('typing over a selection that spans paragraphs and formatting', async () => {
		await setEditor('<p>one <i>two</i> three</p><p>four <b>five</b></p><p>six</p>');
		await on(pageB, async (page) => {
			await placeCaret(page, [1, 1], [4, 2]);
			await page.keyboard.type('X');
		});
		await expectConverged();
		expect(await editorText(pageA)).toContain('one tXve');
	});

	test('bold, italic and lists through the browser\'s editing commands', async () => {
		await setEditor('<p>make some of this bold</p><p>item one</p><p>item two</p>');
		await on(pageA, async (page) => {
			await placeCaret(page, [0, 5], [0, 12]);
			await page.evaluate(() => document.execCommand('bold'));
			await placeCaret(page, [0, 0], [0, 4]);
			await page.evaluate(() => document.execCommand('italic'));
			await placeCaret(page, [3, 0], [4, 'end']);
			await page.evaluate(() => document.execCommand('insertUnorderedList'));
		});
		await expectConverged();
		expect(await pageB.evaluate(() => document.querySelectorAll('#editor li').length)).toBe(2);
		expect(await pageB.evaluate(() => document.querySelector('#editor b, #editor strong')?.textContent)).toBe('some of');
	});

	test('pasting HTML into the middle of text', async () => {
		await setEditor('<p>before after</p>');
		await on(pageB, async (page) => {
			await placeCaret(page, [0, 7]);
			await page.evaluate(() => document.execCommand('insertHTML', false,
				'<b>pasted</b> <a href="https://example.com/?a=1&amp;b=2">link</a><p>a new paragraph</p>'));
		});
		await expectConverged();
		expect(await editorText(pageA)).toContain('pasted');
		expect(await pageA.evaluate(() => document.querySelector('#editor a')?.getAttribute('href'))).toBe('https://example.com/?a=1&b=2');
	});

	test('undo and redo', async () => {
		await setEditor('<p>undo me</p>');
		await on(pageA, async (page) => {
			await placeCaret(page, [0, 'end']);
			await page.keyboard.type(' please');
			await page.evaluate(() => document.execCommand('bold'));
			await page.keyboard.press('Enter');
			await page.keyboard.type('next');
		});
		await expectConverged('after editing');
		const edited = await editorText(pageA);
		await on(pageA, async (page) => {
			for (let i = 0; i < 3; i++) await page.evaluate(() => document.execCommand('undo'));
		});
		await expectConverged('after undo');
		await on(pageA, async (page) => {
			for (let i = 0; i < 3; i++) await page.evaluate(() => document.execCommand('redo'));
		});
		await expectConverged('after redo');
		expect(await editorText(pageB)).toBe(edited);
	});

	test('emoji and other text outside the BMP, typed and deleted', async () => {
		await setEditor('<p>ab</p>');
		await on(pageA, async (page) => {
			await placeCaret(page, [0, 1]);
			await page.keyboard.type('😀👍🏽𝔘漢é');
		});
		await expectConverged('after typing');
		expect(await editorText(pageB)).toBe('a😀👍🏽𝔘漢éb');
		await on(pageB, async (page) => {
			await placeCaret(page, [0, 'end']);
			await page.keyboard.press('ArrowLeft');
			for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
		});
		await expectConverged('after deleting');
		expect(await editorText(pageA)).toBe('a😀👍🏽b');
	});

	test('select all and type replaces the content', async () => {
		await setEditor('<p>one</p><ul><li>two</li></ul><p><b>three</b></p>');
		await on(pageB, async (page) => {
			await placeCaret(page, [0, 0]);
			await page.evaluate(() => document.execCommand('selectAll'));
			await page.keyboard.type('fresh');
		});
		await expectConverged();
		expect((await editorText(pageA)).trim()).toBe('fresh');
	});
});

/** A small seeded PRNG (mulberry32). */
function random(seed) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		int: (n) => Math.floor(next() * n),
		pick: (list) => list[Math.floor(next() * list.length)],
	};
}

const TEXTS = ['a', 'bc', 'Hello', ' ', 'é', '漢字', '😀', '👍🏽', 'x y', '&<>"'];
const SNIPPETS = ['<b>bold</b> text', '<p>a pasted paragraph</p>', '<span style="color: red">red</span>', 'plain',
	'<ul><li>listed</li></ul>', '<i>it</i><br>after a break'];

/** One random editing action on a page; returns a description for the log. */
async function randomAction(page, rng) {
	const action = rng.pick(['click', 'caret', 'select', 'type', 'type', 'type', 'enter', 'backspace', 'delete',
		'arrows', 'format', 'paste', 'list', 'undo']);
	switch (action) {
		case 'click': {
			const box = await page.evaluate(() => {
				const r = document.getElementById('editor').getBoundingClientRect();
				return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, 400) };
			});
			const x = box.x + 2 + rng.next() * (box.width - 4);
			const y = box.y + 2 + rng.next() * (box.height - 4);
			await page.mouse.click(x, y);
			return `click ${Math.round(x)},${Math.round(y)}`;
		}
		case 'caret':
		case 'select': {
			const count = await page.evaluate(() => {
				const walker = document.createTreeWalker(document.getElementById('editor'), NodeFilter.SHOW_TEXT);
				let n = 0;
				while (walker.nextNode()) n++;
				return n;
			});
			if (count === 0) return 'no text to place the caret in';
			const start = [rng.int(count), rng.int(12)];
			const end = action === 'select' ? [start[0] + rng.int(3), rng.int(12)] : undefined;
			await placeCaret(page, start, end && end[0] >= start[0] ? end : undefined);
			return `${action} ${JSON.stringify(start)}${end ? ' ' + JSON.stringify(end) : ''}`;
		}
		case 'type': {
			const text = rng.pick(TEXTS);
			await page.keyboard.type(text);
			return `type ${JSON.stringify(text)}`;
		}
		case 'enter':
			await page.keyboard.press('Enter');
			return 'Enter';
		case 'backspace':
		case 'delete': {
			const times = 1 + rng.int(4);
			for (let i = 0; i < times; i++) await page.keyboard.press(action === 'delete' ? 'Delete' : 'Backspace');
			return `${action} x${times}`;
		}
		case 'arrows': {
			const key = rng.pick(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
			const shift = rng.next() < 0.5;
			const times = 1 + rng.int(5);
			if (shift) await page.keyboard.down('Shift');
			for (let i = 0; i < times; i++) await page.keyboard.press(key);
			if (shift) await page.keyboard.up('Shift');
			return `${shift ? 'Shift+' : ''}${key} x${times}`;
		}
		case 'format': {
			const command = rng.pick(['bold', 'italic', 'underline', 'strikeThrough', 'removeFormat']);
			await page.evaluate((c) => document.execCommand(c), command);
			return command;
		}
		case 'paste': {
			const snippet = rng.pick(SNIPPETS);
			await page.evaluate((s) => document.execCommand('insertHTML', false, s), snippet);
			return `paste ${JSON.stringify(snippet)}`;
		}
		case 'list': {
			const command = rng.pick(['insertUnorderedList', 'insertOrderedList', 'indent', 'outdent']);
			await page.evaluate((c) => document.execCommand(c), command);
			return command;
		}
		case 'undo': {
			const command = rng.pick(['undo', 'undo', 'redo']);
			await page.evaluate((c) => document.execCommand(c), command);
			return command;
		}
	}
}

describe(`random editing (seed ${SEED})`, () => {
	const log = [];

	beforeAll(async () => {
		console.log(`contentEditable random editing: seed ${SEED} (replay with MWS_TEST_SEED=${SEED})`);
		await setEditor('<p>The quick <b>brown</b> fox</p><p>jumps over <i>the lazy</i> dog</p><ul><li>one</li><li>two</li></ul>');
		for (const page of [pageA, pageB]) await page.evaluate(() => (window.__errors = []));
	});

	test(`${STEPS} steps, alternating pages, in sync after every step`, async () => {
		const rng = random(SEED);
		for (let step = 0; step < STEPS; step++) {
			const page = step % 4 < 2 ? pageA : pageB;
			await page.bringToFront();
			if (step % 4 === 0 || step % 4 === 2) await page.focus('#editor');
			const description = await randomAction(page, rng);
			log.push(`${step} ${page === pageA ? 'A' : 'B'}: ${description}`);
			const difference = await converged();
			if (difference) {
				throw new Error(`Pages differ after step ${step} (seed ${SEED}):\n${log.slice(-15).join('\n')}\n`
					+ `A: ${visible(difference.a)}\nB: ${visible(difference.b)}`);
			}
		}
	}, STEPS * 3000);

	test(`${ROUNDS} rounds of both pages editing at the same time converge`, async () => {
		const rng = random(SEED + 1);
		for (let round = 0; round < ROUNDS; round++) {
			// Both actions are decided first, so the log does not depend on timing.
			const pick = () => random(rng.int(2 ** 31));
			const [rngA, rngB] = [pick(), pick()];
			const descriptions = await Promise.all([
				pageA.focus('#editor').then(() => randomAction(pageA, rngA)),
				pageB.focus('#editor').then(() => randomAction(pageB, rngB)),
			]);
			log.push(`round ${round}: A ${descriptions[0]} | B ${descriptions[1]}`);
			const difference = await converged(10000);
			if (difference) {
				throw new Error(`Pages differ after concurrent round ${round} (seed ${SEED}):\n${log.slice(-10).join('\n')}\n`
					+ `A: ${visible(difference.a)}\nB: ${visible(difference.b)}`);
			}
		}
	}, ROUNDS * 5000);

	test('a freshly loaded page shows the same, and no edit failed', async () => {
		const pageC = await env.openStrate(url, 'C');
		expect(await snapshot(pageC), `seed ${SEED}`).toEqual(await snapshot(pageA));
		await pageC.close();
		expect(await pageA.evaluate(() => window.__errors), `seed ${SEED}`).toEqual([]);
		expect(await pageB.evaluate(() => window.__errors), `seed ${SEED}`).toEqual([]);
		expect(env.pageErrors, `seed ${SEED}`).toEqual([]);
	});
});
