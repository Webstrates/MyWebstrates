'use strict';

// Port of Webstrates tests/functional-tests/1-webstrate-objects.mjs: the `webstrate` objects on
// window, the body, and nodes made by createElement, createElementNS and cloneNode; no wid on
// transient elements; the same wid on both pages. `permissions` is left out of the window
// object's keys: MyWebstrates has no permissions.
//
// Known failures (test.fails, also on main): webstrate.untag does not exist; on the other page,
// element.webstrate.id is missing (the element has the wid, as __wid, but its webstrate object
// does not get it).

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

/** Which of `keys` the object has, and whether it has a wid (`id`). */
const describeObject = (expression, keys) =>
	`(() => { const o = ${expression}; return { keys: ${JSON.stringify(keys)}.filter((k) => k in o), hasId: 'id' in o && o.id !== undefined }; })()`;

test('the webstrate object on window has the expected properties', async () => {
	const keys = ['on', 'off', 'restore', 'tag', 'user'];
	expect((await pageA.evaluate(describeObject('window.webstrate', keys))).keys).toEqual(keys);
	expect(await pageA.evaluate(() => window.webstrate.id)).toBe('document');
	expect(await pageA.evaluate(() => window.webstrate.isStatic)).toBe(false);
	expect(await pageA.evaluate(() => typeof window.webstrate.webstrateId)).toBe('string');
});

test.fails('webstrate.untag exists', async () => {
	expect(await pageA.evaluate(() => typeof window.webstrate.untag)).toBe('function');
});

test('the webstrate object on body has on and off', async () => {
	expect((await pageA.evaluate(describeObject('document.body.webstrate', ['on', 'off']))).keys).toEqual(['on', 'off']);
});

for (const [how, expression] of [
	['document.createElement', "document.createElement('div').webstrate"],
	['document.createElementNS', "document.createElementNS('http://www.w3.org/1999/xhtml', 'div').webstrate"],
	['cloneNode', "document.createElement('div').cloneNode(true).webstrate"],
]) {
	test(`a node made with ${how} has a webstrate object without a wid`, async () => {
		expect(await pageA.evaluate(describeObject(expression, ['on', 'off']))).toEqual({ keys: ['on', 'off'], hasId: false });
	});
}

test('a transient element and its children get no wid when inserted', async () => {
	await pageA.evaluate(() => document.body.appendChild(document.createElement('transient')));
	expect(await waitForFunction(pageA, () => document.querySelector('transient').webstrate.id, 500)).toBe(false);
	await pageA.evaluate(() => document.querySelector('transient').appendChild(document.createElement('div')));
	expect(await waitForFunction(pageA, () => document.querySelector('transient > div').webstrate.id, 500)).toBe(false);
});

test.fails('an inserted element has the same wid on the other page', async () => {
	await pageA.evaluate(() => document.body.appendChild(Object.assign(document.createElement('div'), { id: 'wid-check' })));
	expect(await waitForFunction(pageB, () => document.getElementById('wid-check'), 5000)).toBe(true);
	const widA = await pageA.evaluate(() => document.getElementById('wid-check').webstrate.id);
	expect(widA).toBeTruthy();
	expect(await pageB.evaluate(() => document.getElementById('wid-check').webstrate.id)).toBe(widA);
});
