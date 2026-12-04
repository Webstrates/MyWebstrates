import { test } from 'vitest';
import { linkPeers, makePeer, shutdown } from '../test/helpers.js';
const log = (...a) => process.stderr.write(['PROBE', ...a].map(String).join(' ') + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tryFind = (p, url) => p.repo.find(url).then((h) => 'found ' + JSON.stringify(h.doc()), (e) => 'REJECTED ' + e.message.slice(0, 40));

test('probe: does a middle node forward lookups to a non-server peer?', async () => {
	// A has the doc before connecting, so nothing was pushed to the SW.
	const sw = makePeer(), a = makePeer(), b = makePeer();
	const h = await a.repo.create({ onlyInA: true });
	await linkPeers(b, sw);
	await linkPeers(a, sw);
	log('B find immediately (A connected, doc open in A):', await tryFind(b, h.url));
	await sleep(1000);
	log('B find after 1s:', await tryFind(b, h.url));
	log('SW find:', await tryFind(sw, h.url));
	log('B find after SW opened it:', await tryFind(b, h.url));
	await shutdown(sw, a, b);
});

test('probe: accept vs connect side, A accepting a connection from the SW', async () => {
	const sw = makePeer(), a = makePeer(), b = makePeer();
	const h = await a.repo.create({ onlyInA: true });
	await linkPeers(b, sw);
	await linkPeers(sw, a); // SW connects *to* A, like it connects to servers
	await sleep(200);
	log('[SW->A] B find:', await tryFind(b, h.url));
	await shutdown(sw, a, b);
});
