'use strict';

// Port of Webstrates tests/functional-tests/2-prototype-overrides.mjs: Webstrates wraps
// Node.prototype.cloneNode and Document.prototype.importNode; strate code that wraps them again
// (on 'loaded', after Webstrates) must get called, and the nodes must keep their webstrate
// objects.
//
// Known failures (test.fails, also on main): MyWebstrates wraps cloneNode on Element.prototype
// (nodeObjects.js), so a cloneNode override on Node.prototype is skipped for elements, and an
// importNode override on Document.prototype is not called either. Upstream fixed this.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { sleep, twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, page;

beforeAll(async () => {
	({ env, pageA: page } = await twoPagesOnNewStrate());
	await page.evaluate(() => {
		document.head.innerHTML += `
			<script>
				window.__overrides = { cloneNode: 0, importNode: 0 };
				webstrate.on('loaded', function() {
					const cloneNode = Node.prototype.cloneNode;
					Node.prototype.cloneNode = function(deep, ...unused) {
						window.__overrides.cloneNode++;
						return cloneNode.call(this, deep, ...unused);
					};
					const importNode = Document.prototype.importNode;
					Document.prototype.importNode = function(externalNode, deep, ...unused) {
						window.__overrides.importNode++;
						return importNode.call(this, externalNode, deep, ...unused);
					};
					const div = document.createElement('div');
					window.__clone = div.cloneNode(true);
					window.__import = document.importNode(div, true);
				});
			</script>
		`;
	});
	await sleep(1000);
	await env.reloadStrate(page);
	expect(await waitForFunction(page, () => window.__overrides, 5000)).toBe(true);
});

afterAll(async () => {
	await env?.stop();
});

test.fails('a cloneNode override in strate code gets called', async () => {
	expect(await waitForFunction(page, () => window.__overrides.cloneNode > 0, 5000)).toBe(true);
});

test.fails('an importNode override in strate code gets called', async () => {
	expect(await waitForFunction(page, () => window.__overrides.importNode > 0, 5000)).toBe(true);
});

test('cloned and imported nodes still get webstrate objects', async () => {
	expect(await waitForFunction(page, () => window.__clone?.webstrate && window.__import?.webstrate, 5000)).toBe(true);
});
