'use strict';

// Subduction transport over a MessagePort, used between pages and the service worker
// (MIGRATION.md §4.3). Subduction's own makeMessagePortTransport does not tell the other side
// when a connection closes, which this one does.

const CLOSE = '__mywebstrates_transport_close__';

/**
 * Subduction Transport over a MessagePort.
 *
 * MessagePorts give no reliable close signal in browsers, so the closing side sends an
 * explicit control message. Detecting a terminated service worker needs a heartbeat on top.
 */
class MessagePortTransport {
	constructor(port) {
		this.port = port;
		this.queue = [];
		this.waiters = [];
		this.closed = false;
		this.disconnectCallbacks = [];
		this.port.onmessage = (event) => {
			if (event.data === CLOSE) {
				this.#close();
				return;
			}
			const bytes = new Uint8Array(event.data);
			const waiter = this.waiters.shift();
			if (waiter) waiter.resolve(bytes);
			else this.queue.push(bytes);
		};
		this.port.start?.();
	}

	async sendBytes(bytes) {
		if (this.closed) throw new Error('MessagePortTransport: send on closed transport');
		// Copy so we can transfer the buffer without detaching memory owned by the caller (WASM).
		const copy = bytes.slice();
		this.port.postMessage(copy.buffer, [copy.buffer]);
	}

	recvBytes() {
		if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
		if (this.closed) return Promise.reject(new Error('MessagePortTransport: closed'));
		return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
	}

	async disconnect() {
		if (this.closed) return;
		try {
			this.port.postMessage(CLOSE);
		} catch (e) {
			// The other side may already be gone.
		}
		this.#close();
	}

	onDisconnect(callback) {
		if (this.closed) callback();
		else this.disconnectCallbacks.push(callback);
	}

	#close() {
		if (this.closed) return;
		this.closed = true;
		this.port.close();
		for (const waiter of this.waiters) waiter.reject(new Error('MessagePortTransport: closed'));
		this.waiters = [];
		for (const callback of this.disconnectCallbacks) {
			try {
				callback();
			} catch (e) {
				console.error(e);
			}
		}
	}
}

export const messagePortTransport = { MessagePortTransport };
