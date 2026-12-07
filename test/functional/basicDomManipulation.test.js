'use strict';

// Port of Webstrates tests/functional-tests/1-basic-dom-manipulation.mjs (d2a1636). Not ported:
// copying into existing documents (?copy=, server-side).

import { afterAll, beforeAll, expect, test } from 'vitest';
import { sleep, twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, pageA, pageB;

beforeAll(async () => {
	({ env, pageA, pageB } = await twoPagesOnNewStrate());
});

afterAll(async () => {
	await env?.stop();
});

test('body does not initially contain "Hello, world!"', async () => {
	const innerHTML = await pageA.evaluate(() => document.body.innerHTML);
	expect(innerHTML).not.toBe('Hello, world!');
});

test('body eventually contains "Hello, world!" on the other page', async () => {
	await pageB.evaluate(() => {
		document.body.innerHTML = 'Hello, world!';
	});
	expect(await waitForFunction(pageA, () => document.body.innerHTML === 'Hello, world!')).toBe(true);
});

test('select element with selected attribute is selected on the inserting page', async () => {
	await pageA.evaluate(() => {
		document.body.innerHTML += `
			<select>
				<option value="value1">Value 1</option>
				<option value="value2" selected>Value 2</option>
				<option value="value3">Value 3</option>
			</select>`;
	});
	const selected = await pageA.evaluate(() => document.querySelector('select').selectedOptions[0].getAttribute('value'));
	const shouldBeSelected = await pageA.evaluate(() => document.querySelector('select > option[selected]').getAttribute('value'));
	expect(selected).toBe(shouldBeSelected);
});

test('select element with selected attribute is selected on the other page', async () => {
	expect(await waitForFunction(pageB, () => document.querySelector('select'))).toBe(true);
	const selected = await pageB.evaluate(() => document.querySelector('select').selectedOptions[0].getAttribute('value'));
	const shouldBeSelected = await pageB.evaluate(() => document.querySelector('select > option[selected]').getAttribute('value'));
	expect(selected).toBe(shouldBeSelected);
});

test('select element with selected attribute is selected after reload', async () => {
	await env.reloadStrate(pageA);
	const selected = await pageA.evaluate(() => document.querySelector('select').selectedOptions[0].getAttribute('value'));
	const shouldBeSelected = await pageA.evaluate(() => document.querySelector('select > option[selected]').getAttribute('value'));
	expect(selected).toBe(shouldBeSelected);
});

test('an attribute name containing " is replaced with _', async () => {
	await pageA.evaluate(() => {
		document.body.innerHTML = '<div foo"="bar"></div>';
	});
	await sleep(1000);
	const htmlA = await pageA.evaluate(() => document.querySelector('div').outerHTML);
	const htmlB = await pageB.evaluate(() => document.querySelector('div').outerHTML);
	expect(htmlA).toBe('<div foo_="bar"></div>');
	expect(htmlB).toBe(htmlA);
});

test("inserting into the DOM before the 'loaded' event does not throw", async () => {
	await pageA.evaluate(() => {
		document.head.innerHTML = '<script>document.body.innerHTML = "<div></div>";</script>';
	});
	expect(
		await waitForFunction(pageB, () => document.head.innerHTML === '<script>document.body.innerHTML = "<div></div>";</script>')
	).toBe(true);
	env.pageErrors.length = 0;
	await env.reloadStrate(pageA);
	await sleep(500);
	expect(env.pageErrors).toEqual([]);
});

test("setting the title through webstrate.document does not throw (upstream issue #68)", async () => {
	// webstrate.document is a proxy; native setters used to get the proxy as receiver.
	const error = await pageA.evaluate(() => {
		try {
			window.webstrate.document.title = 'Title set through webstrate.document';
			return null;
		} catch (err) {
			return err.message;
		}
	});
	expect(error).toBeNull();
	expect(await pageA.evaluate(() => document.title)).toBe('Title set through webstrate.document');
	expect(await waitForFunction(pageB, () => document.title === 'Title set through webstrate.document')).toBe(true);
});
