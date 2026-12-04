import { test } from 'vitest';
import { linkPeers, makePeer, shutdown } from '../test/helpers.js';
const log = (...a) => process.stderr.write(['PROBE', ...a].map(String).join(' ') + '\n');
const tryFind = (p, url) => p.repo.find(url).then(() => 'found', () => 'rejected');

test('probe: immediate lookup, by connection direction (10 runs each)', async () => {
	for (const direction of ['A connects to SW (tab-like)', 'SW connects to A (server-like)']) {
		const results = [];
		for (let i = 0; i < 10; i++) {
			const sw = makePeer(), a = makePeer(), b = makePeer();
			const h = await a.repo.create({ i });
			await linkPeers(b, sw);
			if (direction.startsWith('A')) await linkPeers(a, sw); else await linkPeers(sw, a);
			results.push(await tryFind(b, h.url));
			await shutdown(sw, a, b);
		}
		log(direction + ':', results.filter((r) => r === 'found').length + '/10 found');
	}
});
