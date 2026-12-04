'use strict';

// Subduction transport over a WebRTC data channel (MIGRATION.md §4.5). Replaces the automerge-repo
// 2 WebRTCNetworkAdapter; Subduction authenticates the connection itself, so there is no
// arrive/welcome handshake. Messages are split into chunks, because data channels limit the
// message size; the channel is reliable and ordered, so each chunk only says whether more follow.

const CHUNK_SIZE = 16 * 1024;
const MORE = 1;
const LAST = 0;

class WebRTCTransport {
	constructor(channel) {
		this.channel = channel;
		this.channel.binaryType = 'arraybuffer';
		this.queue = [];
		this.waiters = [];
		this.pending = [];
		this.closed = false;
		this.disconnectCallbacks = [];
		this.channel.addEventListener('message', (event) => this.#receive(new Uint8Array(event.data)));
		this.channel.addEventListener('close', () => this.#close());
	}

	async sendBytes(bytes) {
		if (this.closed) throw new Error('WebRTCTransport: send on closed transport');
		for (let offset = 0; offset < bytes.length || offset === 0; offset += CHUNK_SIZE) {
			const chunk = bytes.subarray(offset, offset + CHUNK_SIZE);
			const frame = new Uint8Array(chunk.length + 1);
			frame[0] = offset + CHUNK_SIZE < bytes.length ? MORE : LAST;
			frame.set(chunk, 1);
			this.channel.send(frame);
			if (bytes.length === 0) break;
		}
	}

	recvBytes() {
		if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
		if (this.closed) return Promise.reject(new Error('WebRTCTransport: closed'));
		return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
	}

	async disconnect() {
		this.channel.close();
		this.#close();
	}

	onDisconnect(callback) {
		if (this.closed) callback();
		else this.disconnectCallbacks.push(callback);
	}

	#receive(frame) {
		this.pending.push(frame.subarray(1));
		if (frame[0] === MORE) return;
		const length = this.pending.reduce((sum, chunk) => sum + chunk.length, 0);
		const bytes = new Uint8Array(length);
		let offset = 0;
		for (const chunk of this.pending) {
			bytes.set(chunk, offset);
			offset += chunk.length;
		}
		this.pending = [];
		const waiter = this.waiters.shift();
		if (waiter) waiter.resolve(bytes);
		else this.queue.push(bytes);
	}

	#close() {
		if (this.closed) return;
		this.closed = true;
		for (const waiter of this.waiters) waiter.reject(new Error('WebRTCTransport: closed'));
		this.waiters = [];
		for (const callback of this.disconnectCallbacks) {
			try {
				callback();
			} catch (error) {
				console.error(error);
			}
		}
	}
}

export const webrtcTransport = { WebRTCTransport };
