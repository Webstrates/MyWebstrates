'use strict';

// The large real strate (../test/data/*.zip) on automerge-repo 3: import with original IDs,
// persistence, and what a tab pays to load it under Option A (empty tab store, sync from the
// SW) vs Option D (shared IndexedDB). MIGRATION.md §4.1. Skipped when the zip is absent.

import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as Automerge from '@automerge/automerge';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-subduction-storage-indexeddb';
import { linkPeers, makePeer, shutdown } from './helpers.js';

const ZIP = resolve(import.meta.dirname, '../../test/data/2Hza8abPssx369KMRPs6ZASnJQo3.zip');
const log = (...args) => process.stderr.write(['[big strate]', ...args].join(' ') + '\n');

let dir, files, originals;

const idOf = (fileName) => fileName.replace(/^(rootDoc|contentDoc)-/, '');

async function timed(label, fn) {
	const start = performance.now();
	const value = await fn();
	log(`${label}: ${Math.round(performance.now() - start)} ms`);
	return value;
}

describe.skipIf(!existsSync(ZIP))('big strate on automerge-repo 3', () => {
	beforeAll(() => {
		globalThis.indexedDB = new IDBFactory();
		dir = mkdtempSync(join(tmpdir(), 'big-strate-'));
		execFileSync('unzip', ['-oq', ZIP, '-d', dir]);
		files = readdirSync(dir);
		originals = new Map(files.map((f) => [idOf(f), Automerge.load(new Uint8Array(readFileSync(join(dir, f))))]));
	});

	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	const contentId = () => idOf(files.find((f) => f.startsWith('contentDoc-')));
	const rootId = () => idOf(files.find((f) => f.startsWith('rootDoc-')));

	test('imports every document with its original ID and persists it (IndexedDB)', async () => {
		const sw = { ...makePeer({ storage: new IndexedDBStorageAdapter() }) };
		await timed('import 20 docs', async () => {
			for (const f of files) await sw.repo.import(new Uint8Array(readFileSync(join(dir, f))), { docId: idOf(f) });
			await sw.repo.flush();
		});
		await shutdown(sw);

		const reopened = makePeer({ storage: new IndexedDBStorageAdapter() });
		const content = await timed('find content doc from IndexedDB (fresh backend)', () => reopened.repo.find(`automerge:${contentId()}`));
		expect(Automerge.getHeads(content.doc()).sort()).toEqual(Automerge.getHeads(originals.get(contentId())).sort());
		expect(JSON.stringify(content.doc().dom).length).toBe(JSON.stringify(originals.get(contentId()).dom).length);
		expect(content.history()).toHaveLength(Automerge.getHistory(originals.get(contentId())).length);
		const root = await reopened.repo.find(`automerge:${rootId()}`);
		expect(root.doc().content).toBe(contentId());
		for (const asset of content.doc().assets) {
			const handle = await reopened.repo.find(`automerge:${asset.id}`);
			expect(handle.doc().data.length).toBe(originals.get(asset.id).data.length);
		}
		await shutdown(reopened);
	}, 120000);

	test('Option A: a tab with an empty store loads the strate from the SW over a MessagePort', async () => {
		const sw = makePeer({ storage: new IndexedDBStorageAdapter() });
		const tab = makePeer();
		await linkPeers(tab, sw);
		const content = await timed('tab find content doc via SW', () => tab.repo.find(`automerge:${contentId()}`));
		expect(JSON.stringify(content.doc().dom).length).toBe(JSON.stringify(originals.get(contentId()).dom).length);
		const bigAsset = content.doc().assets.reduce((a, b) => (originals.get(a.id).data.length > originals.get(b.id).data.length ? a : b));
		await timed(`tab find largest asset (${originals.get(bigAsset.id).data.length} bytes) via SW`, () => tab.repo.find(`automerge:${bigAsset.id}`));
		await shutdown(sw, tab);
	}, 120000);

	test('Option D: a tab sharing the IndexedDB database loads the strate from storage', async () => {
		const sw = makePeer({ storage: new IndexedDBStorageAdapter() });
		const tab = makePeer({ storage: new IndexedDBStorageAdapter() });
		await linkPeers(tab, sw);
		const content = await timed('tab find content doc from shared IndexedDB', () => tab.repo.find(`automerge:${contentId()}`));
		expect(JSON.stringify(content.doc().dom).length).toBe(JSON.stringify(originals.get(contentId()).dom).length);

		// Edits on the big document between the tab and the SW.
		const swContent = await sw.repo.find(`automerge:${contentId()}`);
		await timed('200 sequential edits in the tab', async () => {
			for (let i = 0; i < 200; i++) await content.change((d) => (d.data.counter = i));
		});
		const start = performance.now();
		while (swContent.doc().data.counter !== 199) {
			if (performance.now() - start > 10000) throw new Error('edits did not reach the SW');
			await new Promise((r) => setTimeout(r, 5));
		}
		log(`edits visible in the SW after: ${Math.round(performance.now() - start)} ms`);
		await shutdown(sw, tab);
	}, 120000);
});
