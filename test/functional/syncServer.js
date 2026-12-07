'use strict';

// A local Subduction sync server for the federation suites. Needs subduction_cli matching
// @automerge/subduction 0.27.0 (CLI 0.22.0): SUBDUCTION_BIN=/path/to/subduction

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { freePort, sleep } from './harness.js';

export const SUBDUCTION_BIN = process.env.SUBDUCTION_BIN;
export const hasSyncServer = Boolean(SUBDUCTION_BIN && existsSync(SUBDUCTION_BIN));

const portOpen = (port) =>
	new Promise((resolve) => {
		const socket = net.connect({ host: '127.0.0.1', port });
		socket.once('connect', () => (socket.end(), resolve(true)));
		socket.once('error', () => resolve(false));
	});

/** Starts a server on a free port; `host` is what strate URLs use (`/s/<id>@<host>/`). */
export async function startSyncServer() {
	const port = await freePort();
	const host = `localhost:${port}`;
	const dataDir = mkdtempSync(join(tmpdir(), 'subduction-'));
	const keySeed = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
	const start = (keyArgs) =>
		spawn(SUBDUCTION_BIN, ['server', '--socket', `127.0.0.1:${port}`, '--service-name', host, '--data-dir', dataDir, ...keyArgs], { stdio: 'ignore' });

	const server = {
		host,
		port,
		process: start(['--key-seed', keySeed]),
		async waitUntilListening() {
			const begin = Date.now();
			while (!(await portOpen(port))) {
				if (Date.now() - begin > 10000) throw new Error('Sync server did not start');
				await sleep(100);
			}
		},
		async stop() {
			if (server.process.exitCode === null) {
				server.process.kill();
				await new Promise((resolve) => server.process.once('exit', resolve));
			}
		},
		/** Stops and starts the server on the same port and data, e.g. to take clients offline. */
		async restart() {
			await server.stop();
			server.process = start(['--key-seed', keySeed]);
			await server.waitUntilListening();
		},
		async remove() {
			await server.stop();
			rmSync(dataDir, { recursive: true, force: true });
		},
	};
	await server.waitUntilListening();
	return server;
}
