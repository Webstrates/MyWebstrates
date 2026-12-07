'use strict';

// Port of Webstrates tests/functional-tests/4-dom-stress-test.mjs. Upstream uses two browsers
// connected through the server; without a sync server all pages share one browser profile and
// sync through the service worker.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { SAFARI, sleep, startEnvironment, waitForFunction } from './harness.js';

const PAGES = 6;
// Safari types through WebDriver, one keystroke (and window switch) at a time: far slower.
const KEYSTROKES = SAFARI ? 200 : 1000;

let env, pages, pageA;

const randomChar = () => '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ'[(Math.random() * 56) | 0];

beforeAll(async () => {
	env = await startEnvironment();
	await env.installServiceWorker();
	const url = await env.newStrate();
	pages = [];
	// Open pages one at a time, like upstream does.
	for (let i = 0; i < PAGES; i++) pages.push(await env.openStrate(url, `P${i}`));
	pageA = pages[0];
});

afterAll(async () => {
	await env?.stop();
});

test('body is initially empty', async () => {
	const innerHTML = await pageA.evaluate(() => document.body.innerHTML);
	const attributes = await pageA.evaluate(() => Array.from(document.body.attributes, (attr) => attr.name));
	expect(innerHTML.trim()).toBe('');
	expect(attributes.filter((name) => name !== '__wid')).toEqual([]);
});

test('DOMs eventually become consistent after lots of concurrent typing', async () => {
	await pageA.evaluate(() => document.body.setAttribute('contenteditable', ''));
	for (const page of pages) {
		expect(await waitForFunction(page, () => document.body.hasAttribute('contenteditable'), 5000)).toBe(true);
	}
	// Start from an empty body (a new strate's body holds a newline).
	await pageA.evaluate(() => (document.body.textContent = ''));
	// Text, not innerHTML: Firefox puts a <br> into an empty editable body (and removes it on typing).
	for (const page of pages) {
		expect(await waitForFunction(page, () => document.body.textContent === '', 5000)).toBe(true);
	}

	const typing = [];
	for (let i = 0; i < KEYSTROKES; i++) {
		typing.push(
			(async () => {
				await sleep(Math.random() * 100);
				const page = pages[(Math.random() * pages.length) | 0];
				await page.type('body', randomChar());
			})()
		);
	}
	await Promise.all(typing);

	let innerHTMLs = [];
	const start = Date.now();
	let match = false;
	while (!match && Date.now() - start < 15000) {
		innerHTMLs = await Promise.all(pages.map((page) => page.evaluate(() => document.body.innerHTML)));
		match = innerHTMLs[0].length === KEYSTROKES && innerHTMLs.every((html) => html === innerHTMLs[0]);
		if (!match) await sleep(200);
	}
	expect(innerHTMLs.map((html) => html.length)).toEqual(Array(PAGES).fill(KEYSTROKES));
	expect(new Set(innerHTMLs).size).toBe(1);
}, 60000);
