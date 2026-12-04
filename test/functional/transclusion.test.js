'use strict';

// Port of Webstrates tests/functional-tests/2-transclusion.mjs.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { startEnvironment, waitForFunction } from './harness.js';

const randomString = () => Math.random().toString(36).slice(2, 10);

let env, pageA, pageB, innerUrl, innerId;

beforeAll(async () => {
	env = await startEnvironment();
	await env.installServiceWorker();
	const outerUrl = await env.newStrate();
	innerUrl = await env.newStrate();
	innerId = innerUrl.match(/\/s\/([^/]+)/)[1];
	pageA = await env.openStrate(outerUrl, 'A');
	pageB = await env.openStrate(innerUrl, 'B');
});

afterAll(async () => {
	await env?.stop();
});

const iframeBody = (page, index = 0) => page.evaluate((i) => document.querySelectorAll('iframe')[i].contentDocument.body.innerHTML, index);

test('body is initially empty', async () => {
	expect((await pageA.evaluate(() => document.body.innerHTML)).trim()).toBe('');
});

test('the iframe transcluded event is triggered', async () => {
	await pageA.evaluate((src) => {
		const iframe = document.createElement('iframe');
		iframe.src = src;
		iframe.webstrate.on('transcluded', (webstrateId, clientId) => {
			window.__test_transcluded = true;
			window.__test_transcluded_webstrateId = webstrateId;
			window.__test_transcluded_clientId = clientId;
		});
		document.body.appendChild(iframe);
	}, innerUrl);
	expect(await waitForFunction(pageA, () => window.__test_transcluded, 10000)).toBe(true);
});

test("the webstrate object exists on the iframe's window", async () => {
	expect(await waitForFunction(pageA, () => document.querySelector('iframe').contentWindow.webstrate)).toBe(true);
});

test('the webstrateId from the transcluded event matches the transcluded strate', async () => {
	expect(await pageA.evaluate(() => window.__test_transcluded_webstrateId)).toBe(innerId);
});

test("the iframe's webstrate.webstrateId matches the transcluded strate", async () => {
	expect(await pageA.evaluate(() => document.querySelector('iframe').contentWindow.webstrate.webstrateId)).toBe(innerId);
});

test('the clientId from the transcluded event matches the iframe webstrate.clientId', async () => {
	const fromEvent = await pageA.evaluate(() => window.__test_transcluded_clientId);
	const fromObject = await pageA.evaluate(() => document.querySelector('iframe').contentWindow.webstrate.clientId);
	expect(fromEvent).toBe(fromObject);
});

test('changes made in the iframe reach the other client', async () => {
	const contents = randomString();
	await pageA.evaluate((c) => (document.querySelector('iframe').contentDocument.body.innerHTML = c), contents);
	expect(await waitForFunction(pageB, (c) => document.body.innerHTML === c, 2000, contents)).toBe(true);
});

test('changes made on the other client reach the iframe', async () => {
	const contents = randomString();
	await pageB.evaluate((c) => (document.body.innerHTML = c), contents);
	await waitForFunction(pageA, (c) => document.querySelector('iframe').contentDocument.body.innerHTML === c, 2000, contents);
	expect(await iframeBody(pageA)).toBe(contents);
});

test("a new iframe's content matches the first iframe's", async () => {
	await pageA.evaluate((src) => {
		const iframe = document.createElement('iframe');
		iframe.src = src;
		document.body.appendChild(iframe);
	}, innerUrl);
	// Higher timeout: the iframe takes a while to load.
	await waitForFunction(
		pageA,
		() => {
			const [first, second] = document.querySelectorAll('iframe');
			return second?.contentWindow.webstrate?.loaded && first.contentDocument.body.innerHTML === second.contentDocument.body.innerHTML;
		},
		10000
	);
	expect(await iframeBody(pageA, 1)).toBe(await iframeBody(pageA, 0));
});

test('changes made in one iframe reach the other iframe', async () => {
	const contents = randomString();
	await pageA.evaluate((c) => (document.querySelector('iframe').contentDocument.body.innerHTML = c), contents);
	expect(
		await waitForFunction(pageA, (c) => {
			const [, second] = document.querySelectorAll('iframe');
			return second.contentDocument.body.innerHTML === c;
		}, 2000, contents)
	).toBe(true);
});
