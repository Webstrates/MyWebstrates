import { test } from 'vitest';
import { linkPeers, makePeer, shutdown } from '../test/helpers.js';
const log = (...a) => process.stderr.write(['PROBE', ...a].map((x) => typeof x === 'object' ? JSON.stringify(x) : String(x)).join(' ') + '\n');

test('probe: latency until the SW can serve a doc the tab just created, and remote-heads events', async () => {
	const sw = makePeer(), a = makePeer(), b = makePeer();
	const linkA = await linkPeers(a, sw); await linkPeers(b, sw);
	for (let i = 0; i < 5; i++) {
		const t0 = performance.now();
		const ha = await a.repo.create({ i });
		const events = [];
		ha.on('remote-heads', (e) => events.push({ t: Math.round(performance.now() - t0), peer: e.peerId === sw.backend.peerId ? 'sw' : e.peerId.slice(0, 6) }));
		const tCreated = performance.now() - t0;
		let tries = 0, hb;
		for (;;) { tries++; try { hb = await b.repo.find(ha.url); break; } catch { await new Promise((r) => setTimeout(r, 10)); } }
		log(`create ${tCreated.toFixed(1)}ms, b found after ${(performance.now() - t0).toFixed(1)}ms (${tries} tries), remote-heads:`, events,
			'syncInfo(sw):', typeof ha.getSyncInfo === 'function' ? ha.getSyncInfo(linkA.acceptingPeerId) : 'n/a');
	}
	await shutdown(sw, a, b);
});
