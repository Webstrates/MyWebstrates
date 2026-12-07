'use strict';

// Drives Safari through safaridriver (W3C WebDriver) with the subset of the puppeteer Browser/Page
// API the functional tests use, so the suites run unchanged: MWS_TEST_BROWSER=safari.
//
// Limits compared with Chrome:
// - One session at a time (safaridriver), so suites must run one after another.
// - No host mapping: Safari cannot be kept off real servers, so suites that import real strates
//   (which federate with e.g. sync.webstrates.net) must not run in Safari.
// - Every session starts with fresh website data; a profile cannot be kept or reused.
// - Errors thrown while a page loads are not seen (pageErrors only collects later ones).
// - Closed pages' windows are blanked and reused, not closed: Safari could hang opening a window
//   right after closing one.
// - A command that takes longer than COMMAND_TIMEOUT fails (Node's own fetch limit is 5 minutes),
//   and an automation Safari left over from a hung run is quit before a new session starts.

import { spawn } from 'node:child_process';
import net from 'node:net';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const freePort = () =>
	new Promise((resolvePort, reject) => {
		const server = net.createServer();
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolvePort(port));
		});
		server.on('error', reject);
	});

const COMMAND_TIMEOUT = 30000;
const PAGE_LOAD_TIMEOUT = 30000;

/** Quits an automation Safari left paired by an earlier run (never the user's own Safari). */
const quitAutomationSafari = () =>
	new Promise((resolve) => spawn('pkill', ['-f', 'Safari.app/Contents/MacOS/Safari.*--automation']).on('exit', resolve));

class TimeoutError extends Error {
	name = 'TimeoutError';
}

// Runs a function source with arguments in the page and reports the (awaited) result.
const EVALUATE = `
const [source, args, done] = arguments;
try {
	const fn = (0, eval)('(' + source + ')');
	Promise.resolve(typeof fn === 'function' ? fn(...args) : fn).then(
		(value) => done({ value: value === undefined ? { __undefined: true } : value }),
		(error) => done({ error: String(error && error.message || error), name: error && error.name }));
} catch (error) {
	done({ error: String(error && error.message || error), name: error && error.name });
}`;

// WebDriver key codes for the puppeteer key names the suites press.
const KEYS = {
	Enter: '\uE007', Backspace: '\uE003', Delete: '\uE017', Tab: '\uE004', Escape: '\uE00C',
	ArrowLeft: '\uE012', ArrowUp: '\uE013', ArrowRight: '\uE014', ArrowDown: '\uE015',
	Shift: '\uE008', Control: '\uE009', Alt: '\uE00A', Meta: '\uE03D', Home: '\uE011', End: '\uE010',
};
const keyValue = (key) => KEYS[key] ?? key;

const COLLECT_ERRORS = `
if (!window.__mwsErrors) {
	window.__mwsErrors = [];
	window.addEventListener('error', (event) => window.__mwsErrors.push(event.message));
	window.addEventListener('unhandledrejection', (event) => window.__mwsErrors.push(String(event.reason && event.reason.message || event.reason)));
}`;

export async function launchSafari() {
	const port = await freePort();
	const driver = spawn('safaridriver', ['-p', String(port)], { stdio: 'ignore' });
	const base = `http://127.0.0.1:${port}`;

	let session;
	for (const start = Date.now(); !session; ) {
		try {
			const response = await fetch(`${base}/session`, {
				method: 'POST',
				body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: 'safari' } } }),
			});
			const { value } = await response.json();
			if (value.error) {
				if (/already paired/.test(value.message)) await quitAutomationSafari();
				throw new Error(`${value.error}: ${value.message}`);
			}
			session = value.sessionId;
		} catch (error) {
			if (Date.now() - start > 15000) {
				driver.kill();
				throw new Error(`Could not start a Safari session: ${error.message}`);
			}
			await sleep(200);
		}
	}

	// WebDriver commands act on the current window, so switching to a page's window and running a
	// command on it must not interleave with another page's commands.
	let queue = Promise.resolve();
	let currentWindow = null;
	const raw = async (method, path, body) => {
		let response;
		try {
			response = await fetch(`${base}/session/${session}${path}`, {
				method,
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(COMMAND_TIMEOUT),
			});
		} catch (error) {
			if (error.name !== 'TimeoutError') throw error;
			throw new TimeoutError(`Safari did not answer ${method} ${path} within ${COMMAND_TIMEOUT / 1000} s`);
		}
		const { value } = await response.json();
		if (value && value.error) {
			const error = new Error(`${value.error}: ${value.message}`);
			error.webdriverError = value.error;
			throw error;
		}
		return value;
	};
	const command = (windowHandle, method, path, body) => {
		const run = queue.then(async () => {
			if (windowHandle && windowHandle !== currentWindow) {
				await raw('POST', '/window', { handle: windowHandle });
				currentWindow = windowHandle;
			}
			return raw(method, path, body);
		});
		queue = run.catch(() => {});
		return run;
	};

	await raw('POST', '/timeouts', { script: COMMAND_TIMEOUT - 5000, pageLoad: PAGE_LOAD_TIMEOUT });
	// Windows without a page, reused by newPage(): the first one, and those of closed pages.
	const spareWindows = [await raw('GET', '/window')];
	currentWindow = spareWindows[0];
	const pages = new Set();

	const browser = {
		async newPage() {
			let handle;
			if (spareWindows.length) {
				handle = spareWindows.pop();
			} else {
				// Windows, not tabs: background tabs are throttled.
				({ handle } = await command(null, 'POST', '/window/new', { type: 'window' }));
			}
			const page = createPage(handle);
			pages.add(page);
			return page;
		},
		async pages() {
			return [...pages];
		},
		async close() {
			try {
				await raw('DELETE', '');
			} finally {
				driver.kill();
				await quitAutomationSafari();
			}
		},
	};

	function createPage(handle) {
		const listeners = { pageerror: new Set(), dialog: new Set() };
		let lastUrl = 'about:blank';
		let closed = false;

		const run = (method, path, body) => command(handle, method, path, body);

		async function acceptDialogs() {
			if (!listeners.dialog.size) return;
			try {
				await run('GET', '/alert/text');
			} catch (error) {
				return; // No dialog open.
			}
			const handlers = [...listeners.dialog];
			listeners.dialog.clear();
			for (const handler of handlers) {
				handler({ accept: () => run('POST', '/alert/accept', {}), dismiss: () => run('POST', '/alert/dismiss', {}) });
			}
		}

		const keyActions = (actions) => run('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard', actions }] });
		const pointerActions = (actions) => run('POST', '/actions',
			{ actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
		let mousePosition = { x: 0, y: 0 };

		const sourceOf = (fn) => (typeof fn === 'function' ? fn.toString() : `() => (${fn})`);

		/** Runs a function, given as source text, in the page. */
		async function evaluate(source, ...args) {
			const result = await run('POST', '/execute/async', { script: EVALUATE, args: [source, args] });
			// A dialog (e.g. confirm()) opened while the script ran: its result is lost.
			if (result === null) {
				await acceptDialogs();
				return undefined;
			}
			if (result.error) {
				const error = new Error(result.error);
				error.name = result.name ?? 'Error';
				throw error;
			}
			return result.value && result.value.__undefined ? undefined : result.value;
		}

		async function afterLoad() {
			lastUrl = await run('GET', '/url');
			await run('POST', '/execute/sync', { script: COLLECT_ERRORS, args: [] });
		}

		async function collectErrors() {
			if (closed || !listeners.pageerror.size) return;
			let messages;
			try {
				messages = await run('POST', '/execute/sync', { script: 'return (window.__mwsErrors || []).splice(0);', args: [] });
			} catch (error) {
				return;
			}
			for (const message of messages ?? []) {
				for (const listener of listeners.pageerror) listener(new Error(message));
			}
		}

		const page = {
			on(event, listener) {
				listeners[event]?.add(listener);
				return page;
			},
			once(event, listener) {
				const wrapped = (...args) => (listeners[event].delete(wrapped), listener(...args));
				listeners[event]?.add(wrapped);
				return page;
			},
			url() {
				return lastUrl;
			},
			async goto(url) {
				await run('POST', '/url', { url });
				await afterLoad();
			},
			async reload() {
				await run('POST', '/refresh', {});
				await afterLoad();
			},
			evaluate: async (fn, ...args) => {
				await acceptDialogs();
				const value = await evaluate(sourceOf(fn), ...args);
				// url() is synchronous: keep it current with navigations made by the page itself.
				lastUrl = await run('GET', '/url');
				await collectErrors();
				return value;
			},
			/** Resolves to true (puppeteer resolves to a handle) once fn returns a truthy value. */
			async waitForFunction(fn, { timeout = 30000, polling = 100 } = {}, ...args) {
				// Only truthiness crosses back: the value may not be serialisable (e.g. a window).
				const truthy = `(...args) => Promise.resolve((${sourceOf(fn)})(...args)).then((value) => !!value)`;
				const start = Date.now();
				for (;;) {
					await acceptDialogs();
					try {
						if (await evaluate(truthy, ...args)) {
							lastUrl = await run('GET', '/url');
							return true;
						}
					} catch (error) {
						// The page may be navigating; keep polling.
					}
					if (Date.now() - start > timeout) throw new TimeoutError(`waitForFunction timed out after ${timeout} ms`);
					await sleep(polling);
				}
			},
			/** Types text into the first element matching selector. */
			async type(selector, text) {
				const element = await run('POST', '/element', { using: 'css selector', value: selector });
				await run('POST', `/element/${Object.values(element)[0]}/value`, { text });
			},
			/** Resolves after the page has loaded a new document. */
			async waitForNavigation({ timeout = 30000 } = {}) {
				const marker = `__mwsDocument${Math.random().toString(36).slice(2)}`;
				await run('POST', '/execute/sync', { script: `window['${marker}'] = true;`, args: [] });
				const start = Date.now();
				for (;;) {
					await acceptDialogs();
					try {
						const fresh = await run('POST', '/execute/sync', {
							script: `return !window['${marker}'] && document.readyState === 'complete';`,
							args: [],
						});
						if (fresh) break;
					} catch (error) {
						// Navigating.
					}
					if (Date.now() - start > timeout) throw new TimeoutError(`waitForNavigation timed out after ${timeout} ms`);
					await sleep(100);
				}
				await afterLoad();
			},
			/** Makes this page's window the current one (WebDriver commands act on it). */
			async bringToFront() {
				await run('GET', '/window');
			},
			async focus(selector) {
				await evaluate(`(s) => document.querySelector(s).focus()`, selector);
			},
			keyboard: {
				/** Types text character by character (whole characters, so emoji stay intact). */
				async type(text) {
					for (const character of Array.from(text)) {
						await keyActions([{ type: 'keyDown', value: character }, { type: 'keyUp', value: character }]);
					}
				},
				async press(key) {
					await keyActions([{ type: 'keyDown', value: keyValue(key) }, { type: 'keyUp', value: keyValue(key) }]);
				},
				async down(key) {
					await keyActions([{ type: 'keyDown', value: keyValue(key) }]);
				},
				async up(key) {
					await keyActions([{ type: 'keyUp', value: keyValue(key) }]);
				},
			},
			mouse: {
				async move(x, y) {
					mousePosition = { x: Math.round(x), y: Math.round(y) };
					await pointerActions([{ type: 'pointerMove', origin: 'viewport', ...mousePosition }]);
				},
				async down() {
					await pointerActions([{ type: 'pointerDown', button: 0 }]);
				},
				async up() {
					await pointerActions([{ type: 'pointerUp', button: 0 }]);
				},
				async click(x, y) {
					mousePosition = { x: Math.round(x), y: Math.round(y) };
					await pointerActions([{ type: 'pointerMove', origin: 'viewport', ...mousePosition },
						{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]);
				},
			},
			async close() {
				if (closed) return;
				closed = true;
				pages.delete(page);
				await run('POST', '/url', { url: 'about:blank' });
				spareWindows.push(handle);
			},
		};
		return page;
	}

	return browser;
}
