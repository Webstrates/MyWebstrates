'use strict';

// Port of Webstrates tests/functional-tests/2-protected-mode.mjs.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { sleep, twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

test('body is initially empty', async () => {
	expect((await pageA.evaluate(() => document.body.innerHTML)).trim()).toBe('');
});

test('webstrate.isProtected exists and is false', async () => {
	expect(await pageA.evaluate(() => window.webstrate.isProtected)).toBe(false);
});

test('can add the data-protected attribute', async () => {
	await pageA.evaluate(() => document.documentElement.setAttribute('data-protected', ''));
	expect(await waitForFunction(pageA, () => document.documentElement.getAttribute('data-protected') === '')).toBe(true);
	expect(await waitForFunction(pageB, () => document.documentElement.getAttribute('data-protected') === '')).toBe(true);
});

// The pages must be reloaded after protecting the document.
test('data-protected is still set after reload', async () => {
	await Promise.all([env.reloadStrate(pageA), env.reloadStrate(pageB)]);
	expect(await waitForFunction(pageA, () => document.documentElement.getAttribute('data-protected') === '')).toBe(true);
});

test('webstrate is protected', async () => {
	expect(await pageA.evaluate(() => window.webstrate.isProtected)).toBe(true);
});

test('an inserted (transient) div is visible on the inserting client', async () => {
	await pageA.evaluate(() => {
		const div = document.createElement('div');
		div.innerHTML = 'X';
		document.body.appendChild(div);
	});
	expect(await waitForFunction(pageA, () => document.body.children.length === 1)).toBe(true);
	expect(await pageA.evaluate(() => document.body.firstElementChild.innerHTML)).toBe('X');
});

test('the transient div is not visible on the other client', async () => {
	expect(await waitForFunction(pageB, () => document.body.children.length > 0)).toBe(false);
});

test('an approved div is visible on the inserting client', async () => {
	await pageA.evaluate(() => {
		const div = document.createElement('div', { approved: true });
		div.innerHTML = 'Y';
		document.body.appendChild(div);
	});
	expect(await waitForFunction(pageA, () => document.body.children.length === 2)).toBe(true);
	expect(await pageA.evaluate(() => document.body.lastElementChild.innerHTML)).toBe('Y');
});

test('the approved div is visible on the other client', async () => {
	expect(await waitForFunction(pageB, () => document.body.children.length === 1)).toBe(true);
});

test('an approved div created with a namespace is visible on the inserting client', async () => {
	await pageA.evaluate(() => {
		const div = document.createElementNS('http://www.w3.org/1999/xhtml', 'div', { approved: true });
		div.innerHTML = 'Y';
		document.body.appendChild(div);
	});
	expect(await waitForFunction(pageA, () => document.body.children.length === 3)).toBe(true);
	expect(await pageA.evaluate(() => document.body.lastElementChild.innerHTML)).toBe('Y');
});

test('the approved namespaced div is visible on the other client', async () => {
	expect(await waitForFunction(pageB, () => document.body.children.length === 2)).toBe(true);
});

test('a transient attribute is visible on the inserting client', async () => {
	await pageA.evaluate(() => document.body.lastElementChild.setAttribute('x', 'Transient attribute'));
	expect(await waitForFunction(pageA, () => document.body.lastElementChild.getAttribute('x'))).toBe(true);
	expect(await pageA.evaluate(() => document.body.lastElementChild.getAttribute('x'))).toBe('Transient attribute');
});

test('the transient attribute is not visible on the other client', async () => {
	expect(await waitForFunction(pageB, () => document.body.getAttribute('x'))).toBe(false);
});

test('an approved attribute is visible on both clients', async () => {
	await pageA.evaluate(() => document.body.lastElementChild.setAttribute('y', 'Non-transient attribute', { approved: true }));
	expect(await waitForFunction(pageA, () => document.body.lastElementChild.hasAttribute('y'))).toBe(true);
	expect(await pageA.evaluate(() => document.body.lastElementChild.getAttribute('y'))).toBe('Non-transient attribute');
	expect(await waitForFunction(pageB, () => document.body.lastElementChild.hasAttribute('y'))).toBe(true);
	expect(await pageB.evaluate(() => document.body.lastElementChild.getAttribute('y'))).toBe('Non-transient attribute');
});

test('edits to an approved attribute are visible to other clients', async () => {
	await sleep(1000);
	await pageA.evaluate(() => document.body.lastElementChild.setAttribute('y', 'Edit A'));
	expect(await waitForFunction(pageB, () => document.body.lastElementChild.getAttribute('y') === 'Edit A')).toBe(true);
	await pageB.evaluate(() => document.body.lastElementChild.setAttribute('y', 'Edit B'));
	expect(await waitForFunction(pageA, () => document.body.lastElementChild.getAttribute('y') === 'Edit B')).toBe(true);
});

test('the id property becomes a non-transient id attribute', async () => {
	await pageA.evaluate(() => (document.body.id = 'body-id'));
	expect(await waitForFunction(pageA, () => document.body.hasAttribute('id'))).toBe(true);
	expect(await pageA.evaluate(() => document.body.id)).toBe('body-id');
	expect(await waitForFunction(pageB, () => document.body.hasAttribute('id'))).toBe(true);
	expect(await pageB.evaluate(() => document.body.id)).toBe('body-id');
});

test('classList.add becomes a non-transient class attribute', async () => {
	await pageA.evaluate(() => document.body.classList.add('class1'));
	expect(await waitForFunction(pageA, () => document.body.getAttribute('class'))).toBe(true);
	expect(await pageA.evaluate(() => document.body.getAttribute('class'))).toBe('class1');
	expect(await waitForFunction(pageB, () => document.body.hasAttribute('class'))).toBe(true);
	expect(await pageB.evaluate(() => document.body.getAttribute('class'))).toBe('class1');
});

test('classList.contains works on both clients', async () => {
	expect(await waitForFunction(pageA, () => document.body.classList.contains('class1'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.body.classList.contains('class1'))).toBe(true);
});

test('style properties become a non-transient style attribute', async () => {
	await pageA.evaluate(() => (document.body.style.backgroundColor = 'hotpink'));
	expect(await waitForFunction(pageA, () => document.body.getAttribute('style'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.body.getAttribute('style'))).toBe(true);
	for (const page of [pageA, pageB]) {
		expect(await page.evaluate(() => document.body.style.backgroundColor)).toBe('hotpink');
		expect(await page.evaluate(() => document.body.getAttribute('style'))).toBe('background-color: hotpink;');
	}
});

test('dataset properties become non-transient data-* attributes', async () => {
	await pageA.evaluate(() => (document.body.dataset.camelCase = 'kebab-case'));
	expect(await waitForFunction(pageA, () => document.body.getAttribute('data-camel-case'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.body.getAttribute('data-camel-case'))).toBe(true);
	for (const page of [pageA, pageB]) {
		expect(await page.evaluate(() => document.body.dataset.camelCase)).toBe('kebab-case');
		expect(await page.evaluate(() => document.body.getAttribute('data-camel-case'))).toBe('kebab-case');
	}
});
