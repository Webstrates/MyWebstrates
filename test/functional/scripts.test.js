'use strict';

// Port of Webstrates tests/functional-tests/1-scripts.mjs: inserted scripts do not run (on either
// page), but run after a reload, in document order. Upstream loads jQuery from a CDN as the
// external script; here it is a data: URL, so the test needs no network.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

const anyScriptRan = () => window.__scriptRunPre || window.__scriptRunPost || window.__external;

test('an inserted script does not run on the inserting page', async () => {
	await pageA.evaluate(() => {
		document.head.innerHTML += `
			<script>window.__scriptRunPre = true; window.__preExternal = typeof window.__external</script>
			<script src="data:text/javascript,window.__external = function () {}"></script>
			<script>window.__scriptRunPost = true; window.__postExternal = typeof window.__external</script>
		`;
	});
	expect(await waitForFunction(pageA, anyScriptRan)).toBe(false);
});

test('an inserted script does not run on the other page', async () => {
	expect(await waitForFunction(pageB, () => document.head.querySelectorAll('script').length >= 3, 5000)).toBe(true);
	expect(await waitForFunction(pageB, anyScriptRan)).toBe(false);
});

test('scripts run after a reload', async () => {
	await env.reloadStrate(pageA);
	expect(await waitForFunction(pageA, () => window.__scriptRunPre && window.__scriptRunPost && window.__external, 5000)).toBe(true);
});

test('scripts run in document order', async () => {
	expect(await pageA.evaluate(() => window.__preExternal)).toBe('undefined');
	expect(await pageA.evaluate(() => window.__postExternal)).toBe('function');
});
