'use strict';

// Initialises both WASM engines from inlined base64, as the app does today for Automerge.
import { initializeBase64Wasm } from '@automerge/automerge-repo/slim';
import { automergeWasmBase64 } from '@automerge/automerge/automerge.wasm.base64';
import { initSync as initSubduction } from '@automerge/subduction/slim';
import { wasmBase64 as subductionWasmBase64 } from '@automerge/subduction/wasm-base64';

const base64ToBytes = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

export async function initializeWasm() {
	const started = performance.now();
	await initializeBase64Wasm(automergeWasmBase64);
	const automergeMs = performance.now() - started;
	initSubduction({ module: base64ToBytes(subductionWasmBase64) });
	return { automergeMs, subductionMs: performance.now() - started - automergeMs };
}
