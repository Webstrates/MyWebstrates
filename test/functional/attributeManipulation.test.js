'use strict';

// Port of Webstrates tests/functional-tests/2-attribute-manipulation.mjs.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { twoPagesOnNewStrate, waitForFunction } from './harness.js';

const randomString = (size = 8) => {
	const alphabet = '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
	let str = '';
	while (size--) str += alphabet[(Math.random() * alphabet.length) | 0];
	return str;
};

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

const attributes = [
	{ title: 'regular attribute', key: 'some-attr', value: randomString() },
	{ title: 'attribute with quotes in value', key: 'quotesInAttribute', value: randomString(3) + '"' + randomString(3) + "'" },
	{ title: 'attribute with ampersand in value', key: 'AMPERSAND_ATTRIBUTE', value: randomString(3) + '&' + randomString(4) },
	{ title: 'long attribute with quotes in value', key: 'quotesInAttributeLong', value: randomString(3) + '"' + randomString(4) + '-'.repeat(88) },
	{ title: 'long attribute with ampersand in value', key: 'AMPERSAND_LONG_ATTRIBUTE', value: randomString(3) + '&' + randomString(4) + '-'.repeat(88) },
	{ title: 'attribute with periods', key: 'some.attr.with.periods', value: randomString() },
];

async function expectAttributeOnBothPages(key, value) {
	await waitForFunction(pageA, (k, v) => document.body.getAttribute(k) === v, 2000, key, value);
	await waitForFunction(pageB, (k, v) => document.body.getAttribute(k) === v, 2000, key, value);
	expect(await pageA.evaluate((k) => document.body.getAttribute(k), key)).toBe(value);
	expect(await pageB.evaluate((k) => document.body.getAttribute(k), key)).toBe(value);
}

describe('setting attributes', () => {
	for (const { title, key, value } of attributes) {
		test(`can set ${title}`, async () => {
			await pageA.evaluate((k, v) => document.body.setAttribute(k, v), key, value);
			await expectAttributeOnBothPages(key, value);
		});
	}
});

const prefixes = [
	{ insertType: 'letter a', insertValue: 'a' },
	{ insertType: 'ampersand', insertValue: '&' },
	{ insertType: 'double quotes', insertValue: '"' },
	{ insertType: 'small random string', insertValue: randomString(3) },
	{ insertType: 'long random string', insertValue: randomString(50) },
];

describe('prepending to attributes', () => {
	for (const { insertType, insertValue } of prefixes) {
		for (const { title, key, value } of attributes) {
			test(`can prepend ${insertType} to ${title}`, async () => {
				// Prepends cumulatively across tests, like upstream: read the current value first.
				const current = await pageB.evaluate((k) => document.body.getAttribute(k), key);
				const combined = insertValue + (current ?? value);
				await pageB.evaluate((k, v) => document.body.setAttribute(k, v), key, combined);
				await expectAttributeOnBothPages(key, combined);
			});
		}
	}
});

// Not in the upstream suite: values that look like HTML entities (report.md §2.1).
describe('escaping edge cases', () => {
	const cases = [
		['literal &amp;', 'entity-amp', 'a&amp;b'],
		// Known bug (report.md §2.1): the receiving page unescapes it to 'a"b'. test.fails keeps
		// the suite green; it starts failing once the bug is fixed - then drop knownBug.
		['literal &quot;', 'entity-quot', 'a&quot;b', { knownBug: true }],
		['literal &dot;', 'entity-dot', 'a&dot;b'],
		['switch & to "', 'switching', ['&', '"']],
	];
	for (const [title, key, values, { knownBug = false } = {}] of cases) {
		(knownBug ? test.fails : test)(`keeps ${title}`, async () => {
			for (const value of [values].flat()) {
				await pageA.evaluate((k, v) => document.body.setAttribute(k, v), key, value);
				await expectAttributeOnBothPages(key, value);
			}
		});
	}
});
