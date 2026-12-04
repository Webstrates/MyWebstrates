import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// Browser harness for the Phase 0 spike: npx vite -c vite.browser.config.js
// Everything resolves to the slim entries; WASM is initialised from base64 (MIGRATION.md §4.9).
const slim = (name) => ({
	find: new RegExp(`^${name.replace('/', '\\/')}$`),
	replacement: `${name}/slim`,
});

export default defineConfig({
	root: fileURLToPath(new URL('./browser', import.meta.url)),
	server: { port: 3334, strictPort: true, fs: { allow: ['..'] } },
	resolve: {
		alias: [slim('@automerge/automerge'), slim('@automerge/automerge-repo'), slim('@automerge/subduction')],
	},
	optimizeDeps: {
		exclude: [
			'@automerge/automerge',
			'@automerge/automerge-repo',
			'@automerge/automerge-repo-subduction',
			'@automerge/automerge-repo-subduction-storage-indexeddb',
			'@automerge/subduction',
		],
		// CommonJS dependencies of the excluded packages still need pre-bundling.
		include: ['eventemitter3', 'debug', 'bs58check', 'cbor-x'],
	},
	build: { target: 'esnext', minify: false },
});
