import { test } from 'vitest';
import { linkPeers, makePeer, shutdown } from '../test/helpers.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('probe: does a tab push a created doc to the SW on its own?', async () => {
	const sw = makePeer(), tab = makePeer();
	const link = await linkPeers(tab, sw);
	const h = await tab.repo.create({ x: 1 });
	await tab.repo.flush();
	for (const ms of [0, 200, 1000, 3000]) {
		await sleep(ms);
		const keys = await sw.backend.subduction?.storage ? 'n/a' : 'n/a';
		const exported = await sw.repo.export(h.url).catch((e) => 'ERR ' + e.message);
		process.stderr.write(["PROBE", `after +${ms}ms sw.export ->`, exported instanceof Uint8Array ? `${exported.length} bytes` : exported].map(String).join(" ") + "\n");
	}
	// Now cut the tab off and see if the SW really has it stored.
	await link.connectingTransport.disconnect();
	const found = await sw.repo.find(h.url).then((x) => x.doc(), (e) => 'ERR ' + e.message);
	process.stderr.write(["PROBE", 'sw.find after tab disconnect ->', found].map(String).join(" ") + "\n");
	await shutdown(sw, tab);
});

test('probe: once the SW has the doc, does tab B find it? And B edits -> A?', async () => {
	const sw = makePeer(), a = makePeer(), b = makePeer();
	await linkPeers(a, sw); await linkPeers(b, sw);
	const ha = await a.repo.create({ x: 1 });
	const hsw = await sw.repo.find(ha.url); // SW pulls from A
	const hb = await b.repo.find(ha.url).then((h) => h, (e) => 'ERR ' + e.message);
	process.stderr.write(["PROBE", 'b.find after sw has it ->', typeof hb === 'string' ? hb : hb.doc()].map(String).join(" ") + "\n");
	if (typeof hb !== 'string') {
		await hb.change((d) => (d.b = 1));
		await sleep(1000);
		process.stderr.write(["PROBE", 'sw sees b edit:', hsw.doc().b, ' a sees b edit:', ha.doc().b].map(String).join(" ") + "\n");
		// Does SW keep the doc open (it does, we hold hsw). What if SW drops it from cache?
	}
	await shutdown(sw, a, b);
});

test('probe: SW never opened the doc, B finds it after A created — with delay', async () => {
	const sw = makePeer(), a = makePeer(), b = makePeer();
	await linkPeers(a, sw); await linkPeers(b, sw);
	const ha = await a.repo.create({ x: 1 });
	await sleep(2000);
	const hb = await b.repo.find(ha.url).then((h) => h.doc(), (e) => 'ERR ' + e.message);
	process.stderr.write(["PROBE", 'b.find after 2s, sw never opened ->', hb].map(String).join(" ") + "\n");
	await shutdown(sw, a, b);
});
