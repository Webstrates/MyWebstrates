'use strict';

// Port of Webstrates tests/functional-tests/4-signal-streams.mjs and
// 4-signal-streams-multi-client.mjs (d2a1636; upstream issue #61): signalStream / on('signalStream')
// / stopStreamSignal, and real WebRTC stream connections between pages. Every page clears
// config.peerConnectionConfig.iceServers, so no STUN server is contacted: pages in one browser
// connect over host candidates.
//
// These used to fail (also on main), fixed as upstream did after the fork: stream handshakes were
// duplicated (a listener fired several times per streamer, connections were made more than once
// per direction), and stopStreamSignal and off('signalStream') removed the first registration
// instead of the given one. "A page leaving" was flaky in Firefox before the fix (1 of 3 runs
// passed), so it is skipped there.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { FIREFOX, sleep, startEnvironment, waitForFunction } from './harness.js';

let env;

beforeAll(async () => {
	env = await startEnvironment();
	await env.installServiceWorker();
});

afterAll(async () => {
	await env?.stop();
});

async function openPages(url, count) {
	const pages = [];
	// One at a time, like upstream.
	for (let i = 0; i < count; i++) {
		const page = await env.openStrate(url, `P${i}`);
		await page.evaluate(() => (window.config.peerConnectionConfig = { iceServers: [] }));
		pages.push(page);
	}
	return pages;
}

/** Waits until `predicate(logs)` holds in the page; logs are the recorded listener/streamer calls. */
const waitForCalls = (page, predicate, timeout = 10000) =>
	waitForFunction(
		page,
		(source) => (0, eval)(source)({ listen: (window.__listenCalls || []).slice(), streamer: (window.__streamerCalls || []).slice() }),
		timeout,
		predicate.toString()
	);

describe('two pages', () => {
	let pageA, pageB;

	beforeAll(async () => {
		[pageA, pageB] = await openPages(await env.newStrate(), 2);
	});

	// A streamer records `label` when a listener on another page accepts its stream.
	const addStreamer = (page, label) =>
		page.evaluate((l) => {
			window.__streamerCalls ||= [];
			window.__streamers ||= {};
			const streamer = () => window.__streamerCalls.push(l);
			window.__streamers[l] = streamer;
			document.body.webstrate.signalStream(streamer);
		}, label);
	const stopStreamer = (page, label) =>
		page.evaluate((l) => {
			document.body.webstrate.stopStreamSignal(window.__streamers[l]);
			delete window.__streamers[l];
		}, label);
	// A listener records `label` when another page offers a stream, and accepts it.
	const addListener = (page, label) =>
		page.evaluate((l) => {
			window.__listenCalls ||= [];
			window.__listeners ||= {};
			const listener = (senderClientId, metaData, accept) => {
				window.__listenCalls.push(l);
				accept(() => {});
			};
			window.__listeners[l] = listener;
			document.body.webstrate.on('signalStream', listener);
		}, label);
	const removeListener = (page, label) =>
		page.evaluate((l) => {
			document.body.webstrate.off('signalStream', window.__listeners[l]);
			delete window.__listeners[l];
		}, label);
	const calls = (page) => page.evaluate(() => ({ listen: (window.__listenCalls || []).slice(), streamer: (window.__streamerCalls || []).slice() }));
	const resetCalls = (page) => page.evaluate(() => ((window.__listenCalls = []), (window.__streamerCalls = [])));

	test('removing a signalStream listener removes that listener, not the first one', async () => {
		await Promise.all([resetCalls(pageA), resetCalls(pageB)]);
		await addStreamer(pageA, 'streamer');
		await addListener(pageB, 'first');
		expect(await waitForCalls(pageB, (logs) => logs.listen.includes('first'))).toBe(true);
		await addListener(pageB, 'second');
		expect(await waitForCalls(pageB, (logs) => logs.listen.includes('second'))).toBe(true);
		expect((await calls(pageB)).listen).toEqual(['first', 'second']);

		await removeListener(pageB, 'second');
		await addStreamer(pageB, 'resub'); // resubscribes B (see upstream)
		await addStreamer(pageA, 'streamer2');
		expect(await waitForCalls(pageB, (logs) => logs.listen.length === 3)).toBe(true);
		expect((await calls(pageB)).listen[2]).toBe('first');

		await removeListener(pageB, 'first');
		await stopStreamer(pageB, 'resub');
		await stopStreamer(pageA, 'streamer');
		await stopStreamer(pageA, 'streamer2');
	});

	test('stopStreamSignal stops the requested streamer, not the first one', async () => {
		await Promise.all([resetCalls(pageA), resetCalls(pageB)]);
		await addStreamer(pageA, 's1');
		await addStreamer(pageA, 's2');
		await stopStreamer(pageA, 's2');
		// s2's registration broadcast may still be on its way; a listener added before it lands hears
		// of s2 too, which is right (the listener cannot know s2 stopped).
		await sleep(1000);
		await addListener(pageB, 'listener');
		expect(await waitForCalls(pageA, (logs) => logs.streamer.length >= 1)).toBe(true);
		expect((await calls(pageA)).streamer).toEqual(['s1']);
		expect((await calls(pageB)).listen).toHaveLength(1);
		await stopStreamer(pageA, 's1');
		await removeListener(pageB, 'listener');
	});

	test('a second listener gets its own connection without duplicating the first', async () => {
		await pageA.evaluate(() => {
			window.__accepts = [];
			const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 120 });
			const ctx = canvas.getContext('2d');
			let hue = 0;
			setInterval(() => {
				hue = (hue + 17) % 360;
				ctx.fillStyle = `hsl(${hue}, 100%, 50%)`;
				ctx.fillRect(0, 0, canvas.width, canvas.height);
			}, 100);
			window.__stream = canvas.captureStream(10);
			document.body.webstrate.signalStream((clientId, connect) => {
				window.__accepts.push({ peer: clientId, stub: connect(window.__stream, {}, () => {}) });
			});
		});
		const listen = () =>
			pageB.evaluate(() => {
				window.__streams ||= [];
				document.body.webstrate.on('signalStream', (senderClientId, metaData, accept) => accept((remoteStream) => window.__streams.push(remoteStream.id)));
			});
		await listen();
		expect(await waitForFunction(pageA, () => window.__accepts.length >= 1, 10000)).toBe(true);
		await listen();
		expect(await waitForFunction(pageA, () => window.__accepts.length >= 2 && window.__accepts.every((a) => a.stub.isConnected()), 10000)).toBe(true);
		expect(await pageA.evaluate(() => window.__accepts.length)).toBe(2);
		expect(await waitForFunction(pageB, () => window.__streams.length === 2, 10000)).toBe(true);
	}, 40000);
});

describe('closing a stream connection', () => {
	// Not ported: upstream's close() only closes the local RTCPeerConnection, and the other side
	// notices seconds later, when ICE reports the connection disconnected (a stopped video showed
	// its last frame until then). close() now tells the other side.
	let pageA, pageB;

	beforeAll(async () => {
		[pageA, pageB] = await openPages(await env.newStrate(), 2);
		await pageA.evaluate(() => {
			window.__stubs = [];
			window.__closed = [];
			const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 120 });
			setInterval(() => canvas.getContext('2d').fillRect(0, 0, 10, 10), 100);
			document.body.webstrate.signalStream((clientId, connect) => {
				const stub = connect(canvas.captureStream(10), {}, () => {});
				stub.onclose(() => window.__closed.push(Date.now()));
				window.__stubs.push(stub);
			});
		});
		await pageB.evaluate(() => {
			window.__stubs = [];
			window.__closed = [];
			window.__listener = (senderClientId, metaData, accept) => {
				const stub = accept(() => {});
				stub.onclose(() => window.__closed.push(Date.now()));
				window.__stubs.push(stub);
			};
			document.body.webstrate.on('signalStream', window.__listener);
		});
	});

	const connected = (page) => waitForFunction(page, () => window.__stubs.length === 1 && window.__stubs[0].isConnected(), 10000);

	test('the listener learns at once that the streamer closed', async () => {
		expect(await connected(pageA)).toBe(true);
		expect(await connected(pageB)).toBe(true);
		await pageA.evaluate(() => window.__stubs[0].close());
		expect(await waitForFunction(pageB, () => window.__closed.length === 1, 1500)).toBe(true);
		expect(await pageB.evaluate(() => window.__stubs[0].isConnected())).toBe(false);
	});

	test('the streamer learns at once that the listener closed', async () => {
		await pageA.evaluate(() => { window.__stubs = []; window.__closed = []; });
		await pageB.evaluate(() => { window.__stubs = []; window.__closed = []; });
		// A new listener registration asks for streams again.
		await pageB.evaluate(() => {
			document.body.webstrate.off('signalStream', window.__listener);
			document.body.webstrate.on('signalStream', (senderClientId, metaData, accept) => window.__stubs.push(accept(() => {})));
		});
		expect(await connected(pageA)).toBe(true);
		await sleep(500);
		await pageB.evaluate(() => window.__stubs.at(-1).close());
		expect(await waitForFunction(pageA, () => window.__closed.length === 1, 1500)).toBe(true);
	});
});

describe('more than two pages (upstream issue #61)', () => {
	let pages;

	beforeAll(async () => {
		pages = await openPages(await env.newStrate(), 4);
		for (const page of pages) {
			await page.evaluate(() => {
				window.__mesh = { clientId: webstrate.clientId, streamerFor: [], listenerFor: [], remoteStreams: [], conns: [], parts: [] };
				webstrate.on('clientPart', (id) => window.__mesh.parts.push(id));
				const canvas = Object.assign(document.createElement('canvas'), { width: 160, height: 120 });
				const ctx = canvas.getContext('2d');
				let hue = 0;
				setInterval(() => {
					hue = (hue + 17) % 360;
					ctx.fillStyle = `hsl(${hue}, 100%, 50%)`;
					ctx.fillRect(0, 0, canvas.width, canvas.height);
				}, 100);
				window.__stream = canvas.captureStream(10);
				window.__registerStreamer = () =>
					document.body.webstrate.signalStream((clientId, connect) => {
						const stub = connect(window.__stream, {}, () => {});
						window.__mesh.streamerFor.push(clientId);
						window.__mesh.conns.push({ side: 'streamer', peer: clientId, stub });
					});
				window.__registerStreamer();
				document.body.webstrate.on('signalStream', (senderClientId, metaData, accept) => {
					const stub = accept((remoteStream) =>
						window.__mesh.remoteStreams.push({ peer: senderClientId, streamId: remoteStream.id, tracks: remoteStream.getTracks().map((t) => t.kind) }));
					window.__mesh.listenerFor.push(senderClientId);
					window.__mesh.conns.push({ side: 'listener', peer: senderClientId, stub });
				});
			});
		}
	}, 120000);

	const meshOf = (page) =>
		page.evaluate(() => ({
			...window.__mesh,
			conns: window.__mesh.conns.map((c) => ({ side: c.side, peer: c.peer, connected: c.stub.isConnected() })),
		}));

	test('every page holds exactly one live connection per direction to each other page', async () => {
		const complete = (peers) => {
			const m = window.__mesh;
			const distinct = (list) => new Set(list).size;
			return m.streamerFor.length === peers && distinct(m.streamerFor) === peers && m.listenerFor.length === peers &&
				distinct(m.listenerFor) === peers && m.remoteStreams.length === peers && m.conns.length === 2 * peers &&
				m.conns.every((c) => c.stub.isConnected());
		};
		const results = await Promise.all(pages.map((page) => waitForFunction(page, complete, 20000, 3)));
		const meshes = await Promise.all(pages.map(meshOf));
		const ids = meshes.map((m) => m.clientId);
		expect(new Set(ids).size).toBe(4);
		for (const mesh of meshes) {
			const others = ids.filter((id) => id !== mesh.clientId).sort();
			expect([...mesh.streamerFor].sort()).toEqual(others);
			expect([...mesh.listenerFor].sort()).toEqual(others);
			expect(mesh.conns).toHaveLength(6);
			expect(mesh.remoteStreams.map((r) => r.tracks)).toEqual([['video'], ['video'], ['video']]);
		}
		expect(results).toEqual([true, true, true, true]);
	}, 60000);

	test.skipIf(FIREFOX)('a page leaving does not disturb the streams between the others', async () => {
		const departed = await pages[3].evaluate(() => webstrate.clientId);
		await pages[3].close();
		const survivors = pages.slice(0, 3);
		for (const page of survivors) {
			expect(await waitForFunction(page, (id) => window.__mesh.parts.includes(id), 15000, departed)).toBe(true);
			expect(await waitForFunction(page, (id) => window.__mesh.conns.every((c) => c.peer === id || c.stub.isConnected()), 15000, departed)).toBe(true);
		}
		// A new streamer still reaches exactly the two remaining pages.
		await pages[2].evaluate(() => window.__registerStreamer());
		const renewed = (id) => {
			const m = window.__mesh;
			return m.streamerFor.length === 5 && new Set(m.streamerFor).size === 3 && m.conns.every((c) => c.peer === id || c.stub.isConnected());
		};
		expect(await waitForFunction(pages[2], renewed, 20000, departed)).toBe(true);
	}, 60000);
});
