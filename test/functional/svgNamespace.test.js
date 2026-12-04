'use strict';

// Port of Webstrates tests/functional-tests/1-svg-namespace.mjs.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

const namespaceOf = (page, selector) => page.evaluate((s) => document.querySelector(s).namespaceURI, selector);

test('body is initially empty', async () => {
	expect((await pageA.evaluate(() => document.body.innerHTML)).trim()).toBe('');
});

test('an inserted svg element shows up on all clients', async () => {
	await pageA.evaluate((ns) => document.body.appendChild(document.createElementNS(ns, 'svg')), SVG_NAMESPACE);
	expect(await waitForFunction(pageA, () => document.querySelector('svg'), 5000)).toBe(true);
	expect(await waitForFunction(pageB, () => document.querySelector('svg'), 5000)).toBe(true);
});

test('svg element has the SVG namespace on all clients', async () => {
	expect(await namespaceOf(pageA, 'svg')).toBe(SVG_NAMESPACE);
	expect(await namespaceOf(pageB, 'svg')).toBe(SVG_NAMESPACE);
});

test('svg element has the SVG namespace after reload', async () => {
	await env.reloadStrate(pageA);
	expect(await namespaceOf(pageA, 'svg')).toBe(SVG_NAMESPACE);
});

test('an inserted rect element shows up on all clients', async () => {
	await pageA.evaluate(() => {
		const svg = document.querySelector('svg');
		svg.appendChild(document.createElementNS(svg.namespaceURI, 'rect'));
	});
	expect(await waitForFunction(pageA, () => document.querySelector('rect'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.querySelector('rect'))).toBe(true);
});

test('rect element has the SVG namespace on all clients', async () => {
	expect(await namespaceOf(pageA, 'rect')).toBe(SVG_NAMESPACE);
	expect(await namespaceOf(pageB, 'rect')).toBe(SVG_NAMESPACE);
});

test('rect element has the SVG namespace after reload', async () => {
	await env.reloadStrate(pageA);
	expect(await namespaceOf(pageA, 'rect')).toBe(SVG_NAMESPACE);
});

test('an inserted foreignObject with a p child shows up on all clients', async () => {
	await pageA.evaluate((ns) => {
		const foreignObject = document.createElementNS(ns, 'foreignObject');
		foreignObject.appendChild(document.createElement('p'));
		document.querySelector('svg').appendChild(foreignObject);
	}, SVG_NAMESPACE);
	expect(await waitForFunction(pageA, () => document.querySelector('svg > foreignObject > p'))).toBe(true);
	expect(await waitForFunction(pageB, () => document.querySelector('svg > foreignObject > p'))).toBe(true);
});

test('foreignObject has the SVG namespace and its p child the XHTML namespace on all clients', async () => {
	for (const page of [pageA, pageB]) {
		expect(await namespaceOf(page, 'svg > foreignObject')).toBe(SVG_NAMESPACE);
		expect(await namespaceOf(page, 'svg > foreignObject > p')).toBe(XHTML_NAMESPACE);
	}
});

test('foreignObject and p keep their namespaces after reload', async () => {
	await env.reloadStrate(pageA);
	expect(await namespaceOf(pageA, 'svg > foreignObject')).toBe(SVG_NAMESPACE);
	expect(await namespaceOf(pageA, 'svg > foreignObject > p')).toBe(XHTML_NAMESPACE);
});
