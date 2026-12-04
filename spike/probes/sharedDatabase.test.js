import 'fake-indexeddb/auto';
import { test } from 'vitest';
import { IndexedDBStorageAdapter } from '@automerge/automerge-repo-subduction-storage-indexeddb';
import { makePeer, shutdown } from '../test/helpers.js';
const log = (...a) => process.stderr.write(['PROBE', ...a].map(String).join(' ') + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('probe: two live backends on one IndexedDB database, no network between them', async () => {
	const a = makePeer({ storage: new IndexedDBStorageAdapter() });
	const b = makePeer({ storage: new IndexedDBStorageAdapter() });
	const ha = await a.repo.create({ v: 1 });
	await a.repo.flush();
	const hb = await b.repo.find(ha.url).then((h) => h, (e) => e);
	log('B finds doc A created:', hb instanceof Error ? 'ERR ' + hb.message : JSON.stringify(hb.doc()));
	if (!(hb instanceof Error)) {
		await ha.change((d) => (d.v = 2)); await a.repo.flush(); await sleep(500);
		log('B sees A later edit without network:', JSON.stringify(hb.doc()));
		await hb.change((d) => (d.fromB = true)); await b.repo.flush();
		await ha.change((d) => (d.fromA = true)); await a.repo.flush();
	}
	await shutdown(a, b);
	const c = makePeer({ storage: new IndexedDBStorageAdapter() });
	const hc = await c.repo.find(ha.url).then((h) => JSON.stringify(h.doc()), (e) => 'ERR ' + e.message);
	log('fresh backend after both wrote concurrently:', hc);
	await shutdown(c);
});
