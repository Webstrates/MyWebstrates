'use strict';

// MIGRATION.md §2, §3.2, §3.3, §3.5: the Repo 3 API assumptions the migration relies on.

import { afterEach, expect, test } from 'vitest';
import * as Automerge from '@automerge/automerge';
import { binaryToDocumentId } from '@automerge/automerge-repo';
import { makePeer, shutdown } from './helpers.js';

const peers = [];
const peer = (options) => {
	const p = makePeer(options);
	peers.push(p);
	return p;
};

afterEach(async () => {
	await shutdown(...peers.splice(0));
});

test('repo.create() and repo.clone() return Promises (§3.2)', async () => {
	const { repo } = peer();
	const created = repo.create({ a: 1 });
	expect(created).toBeInstanceOf(Promise);
	const handle = await created;
	const cloned = repo.clone(handle);
	expect(cloned).toBeInstanceOf(Promise);
	expect((await cloned).doc()).toEqual({ a: 1 });
});

test('new document IDs keep the short v2 form, so strate URLs look the same (§3.5)', async () => {
	const { repo } = peer();
	const handle = await repo.create();
	// coreUtils.getLocationObject() splits on '-' and handleStrateMatch on '/' and '@'.
	expect(handle.documentId).toMatch(/^[1-9A-HJ-NP-Za-km-z]+$/);
	expect(handle.url).toBe(`automerge:${handle.documentId}`);
	const legacyLength = binaryToDocumentId(new Uint8Array(16).fill(7)).length;
	expect(Math.abs(handle.documentId.length - legacyLength)).toBeLessThanOrEqual(1);
});

test('handle.change() returns a Promise but doc() reflects the change synchronously (§3.3)', async () => {
	const { repo } = peer();
	const handle = await repo.create({ items: [] });
	const pending = handle.change((d) => d.items.push('x'));
	expect(pending).toBeInstanceOf(Promise);
	// coreDocument.js and the DOM <-> Automerge sync read the doc right after changing it.
	expect(handle.doc().items).toEqual(['x']);
	await pending;
});

test('change events keep { doc, patches } and report patchInfo.source (§3.5)', async () => {
	const { repo } = peer();
	const handle = await repo.create({ n: 0 });
	const events = [];
	handle.on('change', (event) => events.push(event));
	await handle.change((d) => (d.n = 1));
	expect(events).toHaveLength(1);
	expect(events[0].doc).toEqual({ n: 1 });
	expect(events[0].patches).toEqual([{ action: 'put', path: ['n'], value: 1 }]);
	expect(events[0].patchInfo.source).toBe('change');
});

test('removed v2 handle APIs are gone (§2)', async () => {
	const { repo } = peer();
	const handle = await repo.create();
	expect(handle.whenReady).toBeUndefined();
	expect(handle.inState).toBeUndefined();
	expect(repo.networkSubsystem).toBeUndefined();
	// Not removed, despite the README table: isReady() is true until the document is deleted.
	expect(handle.isReady()).toBe(true);
	await repo.delete(handle.url);
	expect(handle.isReady()).toBe(false);
});

test('find() rejects for an unknown document instead of returning an unavailable handle (§3.1)', async () => {
	const { repo } = peer();
	const missing = binaryToDocumentId(new Uint8Array(16).fill(1));
	await expect(repo.find(`automerge:${missing}`)).rejects.toThrow();
});

test('repo.query() reports unavailable documents (replacement for allowableStates) (§3.1)', async () => {
	const { repo } = peer();
	const missing = binaryToDocumentId(new Uint8Array(16).fill(2));
	const query = repo.query(`automerge:${missing}`);
	const state = await new Promise((resolve) => {
		const unsubscribe = query.subscribe((s) => {
			if (s.status !== 'loading') {
				queueMicrotask(() => unsubscribe());
				resolve(s);
			}
		});
	});
	expect(state.status).toBe('unavailable');
});

test('import({ docId }) preserves a legacy 16-byte ID and its history (§4.8)', async () => {
	const { repo } = peer();
	const legacyId = binaryToDocumentId(crypto.getRandomValues(new Uint8Array(16)));
	let doc = Automerge.from({ content: 'abc' });
	doc = Automerge.change(doc, (d) => (d.more = true));
	const handle = await repo.import(Automerge.save(doc), { docId: legacyId });
	expect(handle.documentId).toBe(legacyId);
	expect(handle.doc()).toEqual({ content: 'abc', more: true });
	expect(handle.history()).toHaveLength(2);
	const found = await repo.find(`automerge:${legacyId}`);
	expect(found.doc()).toEqual({ content: 'abc', more: true });
});

test('the change event fires synchronously inside change() (coreDocument suppressChanges relies on it)', async () => {
	const { repo } = peer();
	const handle = await repo.create({ n: 0 });
	let firedDuringChange = false;
	let inside = false;
	handle.on('change', () => (firedDuringChange = inside));
	inside = true;
	const pending = handle.change((d) => (d.n = 1));
	inside = false;
	await pending;
	expect(firedDuringChange).toBe(true);
});
