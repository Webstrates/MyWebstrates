'use strict';

// webstrate.dataSaved() (report.md §4.1), adapted from Webstrates
// tests/functional-tests/1-data-saved.mjs: edits made right before it are there after a reload.
// Here it means stored locally (upstream: acknowledged by the server).

import { afterAll, beforeAll, expect, test } from 'vitest';
import { startEnvironment, waitForFunction } from './harness.js';

let env, url, page;

beforeAll(async () => {
	env = await startEnvironment();
	await env.installServiceWorker();
	url = await env.newStrate();
	page = await env.openStrate(url, 'page');
}, 60000);

afterAll(async () => {
	await env?.stop();
});

test('DOM changes are saved when waiting for webstrate.dataSaved()', async () => {
	await page.evaluate(async () => {
		document.body.innerHTML = '';
		for (let i = 0; i < 200; i++) {
			document.body.innerHTML += 'X';
		}
		await webstrate.dataSaved();
		window.location.reload();
	});
	await page.waitForNavigation({ waitUntil: 'networkidle0' });
	expect(await waitForFunction(page, () => window.webstrate?.loaded, 20000)).toBe(true);
	expect(await page.evaluate(() => document.body.innerHTML.trim())).toBe('X'.repeat(200));
}, 60000);

test('dataSaved() resolves when nothing is pending', async () => {
	expect(await page.evaluate(async () => {
		await webstrate.dataSaved();
		return 'resolved';
	})).toBe('resolved');
});

test('dataSaved() cannot be overwritten', async () => {
	expect(await page.evaluate(() => {
		try {
			webstrate.dataSaved = () => {};
		} catch (error) {
			return error.message;
		}
	})).toMatch(/cannot be overwritten/);
});
