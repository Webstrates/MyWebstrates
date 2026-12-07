'use strict';

// Browser harness for the functional tests: runs the production build (dist/) in Chrome via
// puppeteer-core. Ported in spirit from Webstrates' tests/functional-tests (see report.md §3.7).
//
// The service worker serves the app from its cache by built file names, so these tests need
// `npm run build` first; `npm run test:functional` does that.
//
// Environment:
//   CHROME_PATH        Chrome/Chromium executable (default: the macOS Google Chrome location)
//   MWS_TEST_HEADLESS  set to "false" to watch the browser
//   MWS_TEST_LOGS      set to "true" to print page console output
//   MWS_TEST_BROWSER   "firefox" or "safari" to run in that browser instead (Safari: safari.js;
//                      suites that need Chrome skip)
//   FIREFOX_PATH       Firefox executable (default: the macOS Firefox location)
//   MWS_TEST_DIST      build to test instead of dist/, e.g. .cache/v2-dist to check whether a
//                      failure already happens with automerge-repo 2 (scripts/buildV2Dist.sh)

import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';
import { launchSafari } from './safari.js';

const ROOT = resolve(import.meta.dirname, '../..');
export const SAFARI = process.env.MWS_TEST_BROWSER === 'safari';
export const FIREFOX = process.env.MWS_TEST_BROWSER === 'firefox';
const CHROME_PATH = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const FIREFOX_PATH = process.env.FIREFOX_PATH ?? '/Applications/Firefox.app/Contents/MacOS/firefox';

// Tests must never reach real Webstrates sync servers: imported strates may federate with them
// (e.g. sync.webstrates.net), and syncing would upload test data.
const launchOptions = (browserName) =>
	browserName === 'firefox'
		? {
				browser: 'firefox',
				executablePath: FIREFOX_PATH,
				// Otherwise a running Firefox takes over the launch and this one exits.
				args: ['--no-remote'],
				// Firefox cannot map single hosts: every host name resolves to 127.0.0.1.
				extraPrefsFirefox: { 'network.dns.forceResolve': '127.0.0.1' },
			}
		: {
				executablePath: CHROME_PATH,
				args: ['--host-resolver-rules=MAP *.webstrates.net 127.0.0.1, MAP webstrates.net 127.0.0.1'],
			};

export const freePort = () =>
	new Promise((resolvePort, reject) => {
		const server = net.createServer();
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolvePort(port));
		});
		server.on('error', reject);
	});

const portOpen = (port) =>
	new Promise((resolveOpen) => {
		const socket = net.connect({ host: '127.0.0.1', port });
		socket.once('connect', () => (socket.end(), resolveOpen(true)));
		socket.once('error', () => resolveOpen(false));
	});

async function startServer(dist, port, config = resolve(import.meta.dirname, 'serve.json')) {
	// cleanUrls off: serve otherwise 301-redirects *.html, and the service worker would cache
	// (and fail to use) the redirects.
	const server = spawn('npx', ['serve', dist, '-l', String(port), '--no-clipboard', '-c', config], {
		cwd: ROOT,
		stdio: 'ignore',
		// Own process group, so stopping it also ends serve itself, not just the npx wrapper.
		detached: true,
	});
	const start = Date.now();
	while (!(await portOpen(port))) {
		if (Date.now() - start > 15000) throw new Error('Static server did not start');
		await sleep(100);
	}
	return server;
}

async function stopServer(server, port) {
	try {
		process.kill(-server.pid, 'SIGTERM');
	} catch (error) {
		// Already gone.
	}
	await waitForPortClosed(port);
}

async function waitForPortClosed(port) {
	const start = Date.now();
	while (await portOpen(port)) {
		if (Date.now() - start > 10000) throw new Error(`Port ${port} still in use`);
		await sleep(100);
	}
}

export const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/**
 * Waits for `fn` (evaluated in the page) to become truthy. Returns false on timeout instead of
 * throwing, like util.waitForFunction in the Webstrates tests.
 */
export async function waitForFunction(page, fn, timeout = 2000, ...args) {
	try {
		await page.waitForFunction(fn, { timeout, polling: 50 }, ...args);
		return true;
	} catch (error) {
		if (error.name === 'TimeoutError') return false;
		throw error;
	}
}

/**
 * Starts a static server for dist/ and a Chrome with a fresh profile (so every suite starts
 * with an empty IndexedDB and no service worker).
 * @param {object} [options]
 * @param {string} [options.dist] Build to serve (default: dist/).
 * @param {number} [options.port] Fixed port, e.g. to serve another build on the same origin.
 * @param {string} [options.profile] Existing Chrome profile directory; kept on stop().
 * @param {string} [options.browser] 'chrome', 'firefox' or 'safari' (default: MWS_TEST_BROWSER, else chrome).
 * @param {string} [options.basePath] Serve the build from this folder (e.g. '/~someone/app')
 *   instead of the root; origin then includes it.
 */
export async function startEnvironment({ dist = process.env.MWS_TEST_DIST ?? 'dist', port: fixedPort, profile: existingProfile, browser: browserName = process.env.MWS_TEST_BROWSER ?? 'chrome', basePath = '' } = {}) {
	// A copy of the build in a subfolder of a temporary root (serve does not follow symlinks).
	let siteRoot, serveConfig;
	if (basePath) {
		siteRoot = mkdtempSync(join(tmpdir(), 'mywebstrates-site-'));
		cpSync(resolve(ROOT, dist), join(siteRoot, basePath), { recursive: true });
		dist = siteRoot;
		// The folder's index.html for the folder itself, as web servers do.
		serveConfig = join(mkdtempSync(join(tmpdir(), 'mywebstrates-serve-')), 'serve.json');
		// (serve only matches the source without the trailing slash.)
		writeFileSync(serveConfig, JSON.stringify({ cleanUrls: false,
			rewrites: [{ source: basePath, destination: `${basePath}/index.html` }] }));
	}
	const safari = browserName === 'safari';
	if (safari && existingProfile) throw new Error('Safari cannot reuse a browser profile');
	const port = fixedPort ?? (await freePort());
	let server = await startServer(dist, port, serveConfig);

	const profile = safari ? null : existingProfile ?? mkdtempSync(join(tmpdir(), 'mywebstrates-test-'));
	const browser = safari ? await launchSafari() : await puppeteer.launch({
		...launchOptions(browserName),
		headless: process.env.MWS_TEST_HEADLESS !== 'false',
		userDataDir: profile,
	});
	const origin = `http://localhost:${port}${basePath}`;

	const env = {
		browserName,
		origin,
		browser,
		port,
		profile,
		// The folder served as the site's root (only with basePath).
		siteRoot,
		pageErrors: [],

		/** A new page with error collection (and console output if MWS_TEST_LOGS=true). */
		async newPage(label = 'page') {
			const page = await browser.newPage();
			page.on('pageerror', (error) => env.pageErrors.push({ label, message: error.message }));
			if (process.env.MWS_TEST_LOGS === 'true') {
				page.on('console', (message) => console.log(`[${label}:${message.type()}] ${message.text()}`));
			}
			return page;
		},

		/** Installs the service worker on the origin. Needed once per browser profile. */
		async installServiceWorker() {
			const page = await env.newPage('install');
			await page.goto(`${origin}/`, { waitUntil: 'networkidle0' });
			if (!(await waitForFunction(page, () => navigator.serviceWorker.controller, 15000))) {
				await page.reload({ waitUntil: 'networkidle0' });
				if (!(await waitForFunction(page, () => navigator.serviceWorker.controller, 15000))) {
					throw new Error('Service worker did not take control');
				}
			}
			await page.close();
		},

		/** Creates a new strate through /new and returns its URL. */
		async newStrate(option = '') {
			const page = await env.newPage('new');
			await page.goto(`${origin}/new${option}`, { waitUntil: 'networkidle0' });
			if (!(await waitForFunction(page, () => window.webstrate && window.webstrate.loaded, 20000))) {
				throw new Error(`Strate did not load after /new (at ${page.url()})`);
			}
			const url = page.url();
			await page.close();
			return url;
		},

		/** Opens a strate and waits for webstrate.loaded. */
		async openStrate(url, label) {
			const page = await env.newPage(label);
			await page.goto(url, { waitUntil: 'networkidle0' });
			if (!(await waitForFunction(page, () => window.webstrate && window.webstrate.loaded, 20000))) {
				throw new Error(`Strate did not load: ${url}`);
			}
			return page;
		},

		/** Reloads a strate page and waits for webstrate.loaded. */
		async reloadStrate(page) {
			await page.reload({ waitUntil: 'networkidle0' });
			if (!(await waitForFunction(page, () => window.webstrate && window.webstrate.loaded, 20000))) {
				throw new Error(`Strate did not load after reload: ${page.url()}`);
			}
		},

		/** Serves another build on the same origin while the browser keeps running (a deploy). */
		async restartServer({ dist: newDist }) {
			await stopServer(server, port);
			server = await startServer(newDist, port, serveConfig);
		},

		async stop() {
			await browser.close();
			await stopServer(server, port);
			if (profile && !existingProfile) rmSync(profile, { recursive: true, force: true });
			if (siteRoot) rmSync(siteRoot, { recursive: true, force: true });
		},
	};
	return env;
}

/** Sets up a suite with a fresh strate open in two pages, A and B. */
export async function twoPagesOnNewStrate(option = '') {
	const env = await startEnvironment();
	await env.installServiceWorker();
	const url = await env.newStrate(option);
	const pageA = await env.openStrate(url, 'A');
	const pageB = await env.openStrate(url, 'B');
	return { env, url, pageA, pageB };
}
