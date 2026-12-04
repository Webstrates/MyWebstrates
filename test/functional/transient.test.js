'use strict';

// Port of Webstrates tests/functional-tests/2-transient.mjs.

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

test('can insert a transient tag into body', async () => {
	await pageA.evaluate(() => document.body.appendChild(document.createElement('transient')));
	expect(await waitForFunction(pageA, () => document.body.innerHTML.trim() === '<transient></transient>')).toBe(true);
});

test('transient tag is not visible to other clients', async () => {
	expect(await waitForFunction(pageB, () => document.body.innerHTML.trim() === '<transient></transient>')).toBe(false);
});

test('regular tag is visible on all clients', async () => {
	await pageA.evaluate(() => document.body.appendChild(document.createElement('span')));
	expect(await waitForFunction(pageA, () => document.body.querySelector('body > transient + span'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.body.querySelector('body > span'))).toBe(true);
});

test('can insert a div into the transient tag', async () => {
	await pageA.evaluate(() => document.querySelector('transient').appendChild(document.createElement('div')));
	expect(await waitForFunction(pageA, () => document.body.querySelector('transient > div'))).toBe(true);
});

test('transient tag is still not visible to other clients', async () => {
	expect(await waitForFunction(pageB, () => document.body.querySelector('transient'))).toBe(false);
});

test('can set a transient attribute on body', async () => {
	await pageA.evaluate(() => document.body.setAttribute('transient-foo', 'bar'));
	expect(await waitForFunction(pageA, () => document.body.getAttribute('transient-foo') === 'bar')).toBe(true);
});

test('transient attribute is not visible on other clients', async () => {
	expect(await waitForFunction(pageB, () => document.body.hasAttribute('transient-foo'))).toBe(false);
});

test('regular attribute is visible on all clients', async () => {
	await pageA.evaluate(() => document.body.setAttribute('regular-foo', 'bar'));
	expect(await waitForFunction(pageA, () => document.body.hasAttribute('regular-foo'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.body.hasAttribute('regular-foo'))).toBe(true);
});

test('custom transient attributes and elements can be defined', async () => {
	env.pageErrors.length = 0;
	await pageA.evaluate(() => {
		const script = document.createElement('script');
		script.innerHTML = `webstrate.on('loaded', () => {
	const isTransientAttribute = webstrate.config.isTransientAttribute;
	webstrate.config.isTransientAttribute = (DOMNode, attributeName) =>
		attributeName.startsWith('custom-') || isTransientAttribute(DOMNode, attributeName);
	const isTransientElement = webstrate.config.isTransientElement;
	webstrate.config.isTransientElement = (DOMNode) =>
		DOMNode.tagName.toLowerCase() === 'custom' || isTransientElement(DOMNode);
});`;
		document.head.appendChild(script);
	});
	await sleep(500);
	expect(env.pageErrors).toEqual([]);
	await env.reloadStrate(pageA);
	await sleep(500);
	expect(env.pageErrors).toEqual([]);
});

test('can set a custom transient attribute on body', async () => {
	await pageA.evaluate(() => document.body.setAttribute('custom-foo', 'bar'));
	expect(await waitForFunction(pageA, () => document.body.getAttribute('custom-foo') === 'bar')).toBe(true);
});

test('custom transient attribute is not visible on other clients', async () => {
	expect(await waitForFunction(pageB, () => document.body.getAttribute('custom-foo') === 'bar')).toBe(false);
});

test('other regular attributes are still visible on all clients', async () => {
	await pageA.evaluate(() => document.body.setAttribute('other-foo', 'bar'));
	expect(await waitForFunction(pageA, () => document.body.hasAttribute('other-foo'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.body.hasAttribute('other-foo'))).toBe(true);
});

test('can insert a custom transient tag into body', async () => {
	await pageA.evaluate(() => document.body.appendChild(document.createElement('custom')));
	expect(await waitForFunction(pageA, () => document.body.querySelector('custom'))).toBe(true);
});

test('custom transient tag is not visible to other clients', async () => {
	expect(await waitForFunction(pageB, () => document.body.querySelector('custom'))).toBe(false);
});

test('other regular tags are still visible on all clients', async () => {
	await pageA.evaluate(() => document.body.appendChild(document.createElement('other')));
	expect(await waitForFunction(pageA, () => document.body.querySelector('body > span + custom + other'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.body.querySelector('body > span + other'))).toBe(true);
});
