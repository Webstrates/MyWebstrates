import { afterAll, beforeAll, expect, test } from 'vitest';
import { twoPagesOnNewStrate } from './harness.js';

let env, url, pageA, pageB;

beforeAll(async () => {
	({ env, url, pageA, pageB } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

test('a new strate loads in two pages', async () => {
	expect(url).toMatch(/\/s\/[1-9A-HJ-NP-Za-km-z]+\/?$/);
	expect(await pageA.evaluate(() => webstrate.loaded)).toBe(true);
	expect(await pageB.evaluate(() => webstrate.loaded)).toBe(true);
	expect(env.pageErrors).toEqual([]);
});
