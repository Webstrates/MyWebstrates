'use strict';

// Port of Webstrates tests/functional-tests/2-transient.mjs (d2a1636).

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

// Added upstream after the fork (d2a1636): elements with a bare `transient` attribute are
// transient, and the attribute itself never syncs. MyWebstrates' default only covers the
// <transient> tag (index.js), so these are known failures (test.fails) until it adopts this.
test.fails('an element with the transient attribute is not visible to other clients', async () => {
	await pageA.evaluate(() => {
		const d = document.createElement('div');
		d.id = 'transient-attribute-div';
		d.setAttribute('transient', '');
		d.appendChild(Object.assign(document.createElement('span'), { id: 'transient-attribute-span' }));
		document.body.appendChild(d);
	});
	expect(await waitForFunction(pageA, () => document.querySelector('#transient-attribute-div > #transient-attribute-span'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.querySelector('#transient-attribute-div'))).toBe(false);
});

test('an element whose transient attribute is removed before insertion is persisted', async () => {
	await pageA.evaluate(() => {
		const d = document.createElement('div');
		d.id = 'no-longer-transient-div';
		d.setAttribute('transient', '');
		d.removeAttribute('transient');
		document.body.appendChild(d);
	});
	expect(await waitForFunction(pageB, () => document.querySelector('#no-longer-transient-div'))).toBe(true);
});

test.fails('adding the transient attribute to a persisted element does not sync the attribute', async () => {
	await pageA.evaluate(() => document.body.appendChild(Object.assign(document.createElement('span'), { id: 'synced-span' })));
	expect(await waitForFunction(pageB, () => document.querySelector('#synced-span'))).toBe(true);
	await pageA.evaluate(() => document.querySelector('#synced-span').setAttribute('transient', ''));
	await sleep(2000);
	expect(await pageB.evaluate(() => document.querySelector('#synced-span').hasAttribute('transient'))).toBe(false);
});

test('a persisted element keeps syncing after getting the transient attribute', async () => {
	await pageA.evaluate(() => document.querySelector('#synced-span').setAttribute('data-foo', 'bar'));
	expect(await waitForFunction(pageB, () => document.querySelector('#synced-span')?.getAttribute('data-foo') === 'bar')).toBe(true);
});

test('the document element with a transient attribute does not stop syncing', async () => {
	env.pageErrors.length = 0;
	await pageA.evaluate(() => document.documentElement.setAttribute('transient', ''));
	await sleep(500);
	expect(env.pageErrors).toEqual([]);
	await pageA.evaluate(() => document.body.appendChild(Object.assign(document.createElement('div'), { id: 'after-html-transient-div' })));
	expect(await waitForFunction(pageB, () => document.querySelector('#after-html-transient-div'))).toBe(true);
});

test('comment nodes are persisted with the default transient configuration', async () => {
	env.pageErrors.length = 0;
	await pageA.evaluate(() => document.body.appendChild(document.createComment('a persisted comment')));
	expect(
		await waitForFunction(pageB, () =>
			Array.from(document.body.childNodes).some((node) => node.nodeType === Node.COMMENT_NODE && node.nodeValue === 'a persisted comment'))
	).toBe(true);
	expect(env.pageErrors).toEqual([]);
});

test('transient elements do not survive a reload', async () => {
	await env.reloadStrate(pageA);
	expect(await waitForFunction(pageA, () => document.querySelector('custom'))).toBe(false);
});
