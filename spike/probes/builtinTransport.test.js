import { test } from 'vitest';
import { makeMessagePortTransport } from '@automerge/subduction';
import { makePeer, shutdown, waitFor } from '../test/helpers.js';
const log = (...a) => process.stderr.write(['PROBE', ...a].map(String).join(' ') + '\n');

test("probe: Subduction's built-in makeMessagePortTransport", async () => {
	const sw = makePeer(), tab = makePeer();
	const { port1, port2 } = new MessageChannel();
	const t1 = makeMessagePortTransport(port1), t2 = makeMessagePortTransport(port2);
	log('transport methods:', Object.getOwnPropertyNames(Object.getPrototypeOf(t1)).concat(Object.keys(t1)).join(','));
	try {
		await Promise.race([
			Promise.all([tab.backend.addConnection(t1, { serviceName: 's' }), sw.backend.acceptConnection(t2, { serviceName: 's' })]),
			new Promise((_, rej) => setTimeout(() => rej(new Error('handshake timeout')), 5000)),
		]);
		const h = await tab.repo.create({ x: 1 });
		const f = await sw.repo.find(h.url);
		log('built-in transport syncs:', JSON.stringify(f.doc()));
		let fired = false; t2.onDisconnect?.(() => (fired = true));
		await t1.disconnect();
		await waitFor(() => fired, { timeout: 2000 }).then(() => log('disconnect propagates: yes'), () => log('disconnect propagates: NO'));
	} catch (e) { log('FAILED:', e.message); }
	await shutdown(sw, tab);
});
