'use strict';

// MIGRATION.md §4.4: a sync server restarting under a connected client.
// Spawns its own subduction_cli (path in SUBDUCTION_BIN) on port 8083; skipped without it.

import { afterAll, describe, expect, test } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { makePeer, shutdown, waitFor } from './helpers.js';
import { createSyncServers } from '../syncServers.js';

const BIN = process.env.SUBDUCTION_BIN;
const PORT = 8083;
const URI = `ws://localhost:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'subduction-restart-'));
const keySeed = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');

let server;
function startServer() {
	server = spawn(BIN, ['server', '--socket', `127.0.0.1:${PORT}`, '--service-name', `localhost:${PORT}`, '--data-dir', dataDir, '--key-seed', keySeed], { stdio: 'ignore' });
	return waitFor(
		() =>
			new Promise((resolve) => {
				const socket = net.connect({ host: '127.0.0.1', port: PORT });
				socket.once('connect', () => (socket.end(), resolve(true)));
				socket.once('error', () => resolve(false));
			}),
		{ timeout: 10000, interval: 100 }
	);
}
async function stopServer() {
	const exited = new Promise((resolve) => server.once('exit', resolve));
	server.kill('SIGTERM');
	await exited;
}

afterAll(async () => {
	if (server && server.exitCode === null) await stopServer();
	rmSync(dataDir, { recursive: true, force: true });
});

describe.skipIf(!BIN || !existsSync(BIN))('sync server restart', () => {
	test('clients reconnect on their own after a server restart; stored data and live sync survive', async () => {
		await startServer();
		const x = makePeer();
		const y = makePeer();
		const xs = createSyncServers(x.backend, { connectTimeout: 3000, retry: { initialMs: 200, maxMs: 1000 } });
		const ys = createSyncServers(y.backend, { connectTimeout: 3000, retry: { initialMs: 200, maxMs: 1000 } });
		const serverPeerId = await xs.add(URI);
		await ys.add(URI);
		const hx = await x.repo.create({ v: 1 });
		await waitFor(async () => {
			try {
				return await y.repo.find(hx.url);
			} catch {
				return false;
			}
		});
		const hy = await y.repo.find(hx.url);

		await stopServer();
		await waitFor(() => xs.status(URI) !== 'connected');
		await hx.change((d) => (d.v = 2)); // edit while the server is down

		await startServer();
		await waitFor(() => xs.status(URI) === 'connected' && ys.status(URI) === 'connected', { timeout: 15000 });
		expect(xs.peerId(URI)).toBe(serverPeerId); // same key seed => same server identity
		await waitFor(() => hy.doc().v === 2, { timeout: 10000 });

		// The restarted server has the document in its own storage: a brand-new client finds it.
		const z = makePeer();
		const zs = createSyncServers(z.backend, { connectTimeout: 3000 });
		await zs.add(URI);
		const hz = await z.repo.find(hx.url);
		expect(hz.doc().v).toBe(2);

		await Promise.all([xs.removeAll(), ys.removeAll(), zs.removeAll()]);
		await shutdown(x, y, z);
	}, 60000);
});
