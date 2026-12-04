'use strict';

// MIGRATION.md §4.1 and §4.8: Subduction IndexedDB storage and migrating v2 local data.

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-subduction-storage-indexeddb';
// The app's current v2 packages, used to produce real v2 data to migrate.
import * as RepoV2 from '../../node_modules/@automerge/automerge-repo/dist/entrypoints/fullfat.js';
import { IndexedDBStorageAdapter as IndexedDBStorageAdapterV2 } from '../../node_modules/@automerge/automerge-repo-storage-indexeddb/dist/index.js';
import { makePeer } from './helpers.js';
import { storageMigration, V2_DATABASE } from '../storageMigration.js';

const open = [];

beforeEach(() => {
	globalThis.indexedDB = new IDBFactory(); // fresh, empty IndexedDB per test
});

afterEach(async () => {
	for (const { repo, storage } of open.splice(0)) {
		await repo.shutdown();
		await storage?.close();
	}
});

function persistentPeer() {
	const storage = new IndexedDBStorageAdapter();
	const peer = { ...makePeer({ storage }), storage };
	open.push(peer);
	return peer;
}

async function closePeer(peer) {
	open.splice(open.indexOf(peer), 1);
	await peer.repo.shutdown();
	await peer.storage.close();
}

/** Writes a strate the way MyWebstrates v2 does: root doc -> content doc -> asset doc. */
async function writeV2Strate() {
	const repo = new RepoV2.Repo({ storage: new IndexedDBStorageAdapterV2(), network: [] });
	const asset = repo.create({ fileName: 'a.bin', data: new Uint8Array([1, 2, 3]) });
	const content = repo.create({ data: ['html', {}, ['body', {}, 'v1']], assets: [] });
	content.change((d) => (d.data[2][2] = 'v2'));
	content.change((d) => d.assets.push({ fileName: 'a.bin', id: asset.documentId }));
	const root = repo.create({ meta: { federations: [] }, content: content.documentId });
	await repo.flush();
	const ids = { root: root.documentId, content: content.documentId, asset: asset.documentId };
	const histories = { content: content.history().length };
	await repo.shutdown();
	return { ids, histories };
}

test('Subduction IndexedDB storage persists documents across a backend restart', async () => {
	const first = persistentPeer();
	const handle = await first.repo.create({ persisted: true });
	await handle.change((d) => (d.edited = 1));
	await closePeer(first);

	const second = persistentPeer();
	const found = await second.repo.find(handle.url);
	expect(found.doc()).toEqual({ persisted: true, edited: 1 });
	expect(found.history()).toHaveLength(2);
});

test('readV2Chunks reads documents written by the real v2 IndexedDB adapter', async () => {
	const { ids } = await writeV2Strate();
	expect(await storageMigration.hasV2Database()).toBe(true);
	const chunks = await storageMigration.readV2Chunks();
	expect([...chunks.keys()].sort()).toEqual(Object.values(ids).sort());
	const content = storageMigration.loadFromChunks(chunks.get(ids.content));
	expect(content.data).toEqual(['html', {}, ['body', {}, 'v2']]);
});

test('hasV2Database is false (and does not create one) when there is no v2 data', async () => {
	expect(await storageMigration.hasV2Database()).toBe(false);
	expect(await storageMigration.hasV2Database()).toBe(false);
});

test('migrate imports a v2 strate with IDs, references, history and binary data intact (§4.8)', async () => {
	const { ids, histories } = await writeV2Strate();
	const peer = persistentPeer();
	const result = await storageMigration.migrate(peer.repo);
	expect(result.failed).toEqual([]);
	expect(result.migrated.sort()).toEqual(Object.values(ids).sort());

	const root = await peer.repo.find(`automerge:${ids.root}`);
	expect(root.documentId).toBe(ids.root);
	const content = await peer.repo.find(`automerge:${root.doc().content}`);
	expect(content.history()).toHaveLength(histories.content);
	const asset = await peer.repo.find(`automerge:${content.doc().assets[0].id}`);
	expect(asset.doc().data).toEqual(new Uint8Array([1, 2, 3]));
});

test('migrated documents survive a restart and the v2 database is left untouched', async () => {
	const { ids } = await writeV2Strate();
	const before = await storageMigration.readV2Chunks();
	const first = persistentPeer();
	await storageMigration.migrate(first.repo);
	await closePeer(first);

	const second = persistentPeer();
	const content = await second.repo.find(`automerge:${ids.content}`);
	expect(content.doc().data).toEqual(['html', {}, ['body', {}, 'v2']]);
	expect(await storageMigration.readV2Chunks()).toEqual(before);
	expect((await indexedDB.databases()).map((db) => db.name)).toContain(V2_DATABASE);
});

test('running the migration twice is harmless', async () => {
	const { ids } = await writeV2Strate();
	const peer = persistentPeer();
	await storageMigration.migrate(peer.repo);
	const again = await storageMigration.migrate(peer.repo);
	expect(again.failed).toEqual([]);
	const content = await peer.repo.find(`automerge:${ids.content}`);
	expect(content.doc().data).toEqual(['html', {}, ['body', {}, 'v2']]);
});

test('edits made after migration merge with the migrated history', async () => {
	const { ids, histories } = await writeV2Strate();
	const peer = persistentPeer();
	await storageMigration.migrate(peer.repo);
	const content = await peer.repo.find(`automerge:${ids.content}`);
	await content.change((d) => (d.data[2][2] = 'v3'));
	expect(content.history()).toHaveLength(histories.content + 1);
});
