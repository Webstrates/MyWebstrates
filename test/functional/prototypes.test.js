'use strict';

// webstrate.newFromPrototypeURL() and newFromPrototypeFile() (report.md §3.5). Prototypes are zips
// with an index.html and assets, e.g. from ?dl. As upstream, they replace this strate unless another
// one is named; strate IDs cannot be chosen here, so naming another makes a new strate.

import { afterAll, beforeAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { SAFARI, twoPagesOnNewStrate, waitForFunction } from './harness.js';

let env, url, pageA, pageB, zipDir, zipBase64;

const title = (page) => page.evaluate(() => document.getElementById('title')?.textContent);
const strateUrl = (id) => new URL(`../${id}/`, url).href;

beforeAll(async () => {
	({ env, url, pageA, pageB } = await twoPagesOnNewStrate());
	const zip = new ZipWriter(new BlobWriter('application/zip'));
	await zip.add('index.html', new TextReader('<!DOCTYPE html><html><head><title>Prototype</title></head>'
		+ '<body><h1 id="title">from the prototype</h1><img src="logo.svg"></body></html>'));
	await zip.add('logo.svg', new TextReader('<svg xmlns="http://www.w3.org/2000/svg"/>'));
	zipBase64 = Buffer.from(await (await zip.close()).arrayBuffer()).toString('base64');
	zipDir = mkdtempSync(join(tmpdir(), 'mywebstrates-prototype-'));
	writeFileSync(join(zipDir, 'prototype.zip'), Buffer.from(zipBase64, 'base64'));
}, 60000);

afterAll(async () => {
	await env?.stop();
	if (zipDir) rmSync(zipDir, { recursive: true, force: true });
});

/** A blob: URL for the prototype zip, made in a page. */
const zipUrl = (page) => page.evaluate((b) => URL.createObjectURL(new Blob(
	[Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], { type: 'application/zip' })), zipBase64);

test('newFromPrototypeURL() with another ID makes a new strate with the prototype and its assets', async () => {
	const id = await pageA.evaluate(async (u) => webstrate.newFromPrototypeURL(u, 'another'), await zipUrl(pageA));
	expect(id).not.toBe(await pageA.evaluate(() => webstrate.webstrateId));
	const page = await env.openStrate(strateUrl(id), 'new');
	expect(await title(page)).toBe('from the prototype');
	expect(await page.evaluate(async () => (await fetch('logo.svg')).headers.get('content-type'))).toBe('image/svg+xml');
	await page.close();
});

test('newFromPrototypeURL() of a ?dl zip copies a strate', async () => {
	await pageA.evaluate(() => (document.body.innerHTML = '<h1 id="title">downloaded</h1>'));
	await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'downloaded', 5000);
	const id = await pageA.evaluate(async () => webstrate.newFromPrototypeURL('?dl', 'another'));
	const page = await env.openStrate(strateUrl(id), 'from dl');
	expect(await title(page)).toBe('downloaded');
	await page.close();
});

test('newFromPrototypeURL() without an ID replaces this strate on all pages', async () => {
	const zip = await zipUrl(pageA);
	await pageA.evaluate(async (u) => webstrate.newFromPrototypeURL(u, undefined, { noreload: true }), zip);
	expect(await waitForFunction(pageB, () => document.getElementById('title')?.textContent === 'from the prototype', 5000)).toBe(true);
	expect(await pageB.evaluate(() => document.title)).toBe('Prototype');
	expect(await pageB.evaluate(async () => (await fetch('logo.svg')).status)).toBe(200);
	await env.reloadStrate(pageA);
	expect(await title(pageA)).toBe('from the prototype');
});

test('newFromPrototypeURL() rejects a URL that cannot be fetched', async () => {
	expect(await pageA.evaluate(async () => {
		try {
			await webstrate.newFromPrototypeURL('nosuchprototype.zip', 'another');
		} catch (error) {
			return error.message;
		}
	})).toMatch(/Could not fetch the prototype: 404/);
});

// Safari's driver cannot answer file choosers.
test.skipIf(SAFARI)('newFromPrototypeFile() asks for a zip file', async () => {
	const [chooser] = await Promise.all([
		pageA.waitForFileChooser(),
		pageA.evaluate(() => {
			window.__made = webstrate.newFromPrototypeFile('another');
		}),
	]);
	await chooser.accept([join(zipDir, 'prototype.zip')]);
	const id = await pageA.evaluate(() => window.__made);
	const page = await env.openStrate(strateUrl(id), 'from file');
	expect(await title(page)).toBe('from the prototype');
	await page.close();
});
