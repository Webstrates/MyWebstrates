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

// Not in the upstream suite: values that look like HTML entities (report.md §2.1). Attribute values
// are stored escaped (& as &amp;, " as &quot;). A literal &quot; used to arrive as " (unescaping
// replaced &amp; first), and elements inserted whole were stored unescaped, so their literal
// entities were decoded on other pages and on reload.
const ENTITY_VALUES = ['a&amp;b', 'a&quot;b', 'a&dot;b', '&amp;quot;', '&&;"&quot;&', 'x&ampy&quotz'];

describe('escaping edge cases', () => {
	const cases = [
		['literal &amp;', 'entity-amp', 'a&amp;b'],
		['literal &quot;', 'entity-quot', 'a&quot;b'],
		['literal &dot;', 'entity-dot', 'a&dot;b'],
		['switch & to "', 'switching', ['&', '"']],
		['a double-escaped entity', 'entity-double', '&amp;quot;'],
		['entities and bare ampersands mixed', 'entity-mixed', ['&&;"&quot;&', 'x&ampy&quotz']],
	];
	for (const [title, key, values] of cases) {
		test(`keeps ${title}`, async () => {
			for (const value of [values].flat()) {
				await pageA.evaluate((k, v) => document.body.setAttribute(k, v), key, value);
				await expectAttributeOnBothPages(key, value);
			}
		});
	}

	test('an element inserted with entity-like attribute values keeps them, also after a reload', async () => {
		await pageA.evaluate((values) => {
			const div = document.createElement('div');
			div.id = 'entity-element';
			values.forEach((value, index) => div.setAttribute(`data-v${index}`, value));
			div.setAttribute('style', 'content: "a&amp;b"');
			document.body.appendChild(div);
		}, ENTITY_VALUES);
		const read = (page) => page.evaluate(() => {
			const div = document.getElementById('entity-element');
			return div && Array.from(div.attributes).filter((a) => a.name.startsWith('data-v')).map((a) => a.value);
		});
		expect(await waitForFunction(pageB, () => document.getElementById('entity-element'), 5000)).toBe(true);
		expect(await read(pageB)).toEqual(ENTITY_VALUES);
		await env.reloadStrate(pageB);
		expect(await read(pageB)).toEqual(ENTITY_VALUES);
		expect(await pageB.evaluate(() => document.getElementById('entity-element').style.content)).toBe('"a&amp;b"');
	});
});

// With config.attributeValueDiffing, long values are synced as text edits on the stored (escaped)
// value, at offsets the DOM value does not have, sometimes ending inside an entity.
describe('attribute value diffing with escaped characters', () => {
	beforeAll(async () => {
		for (const page of [pageA, pageB]) await page.evaluate(() => (window.config.attributeValueDiffing = true));
	});

	afterAll(async () => {
		for (const page of [pageA, pageB]) await page.evaluate(() => (window.config.attributeValueDiffing = false));
	});

	test('edits in the middle of long values with & and " stay exact on both pages and after a reload', async () => {
		let value = '"start" & ' + '-'.repeat(60) + ' &amp; &quot; "end" &';
		await pageA.evaluate((v) => document.body.setAttribute('diffed', v), value);
		await expectAttributeOnBothPages('diffed', value);
		const edits = [
			(v) => v.slice(0, 20) + '&"&amp;' + v.slice(20),
			(v) => v.slice(0, 5) + v.slice(12),
			(v) => v.replace('&amp;', '&quot;'),
			(v) => v.slice(0, 30) + '"' + v.slice(31),
			(v) => '&' + v.slice(3) + '"&quot;',
			(v) => v.replaceAll('&', ''),
		];
		for (const [index, edit] of edits.entries()) {
			value = edit(value);
			// Alternate the editing page, so both pages apply text ops from the other.
			await (index % 2 ? pageB : pageA).evaluate((v) => document.body.setAttribute('diffed', v), value);
			await expectAttributeOnBothPages('diffed', value);
		}
		await env.reloadStrate(pageA);
		expect(await pageA.evaluate(() => document.body.getAttribute('diffed'))).toBe(value);
	});
});
