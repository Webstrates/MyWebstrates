import { defineConfig, mergeConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import base from './vite.browser.config.js';

// Production build of the spike service worker as one self-contained file, mirroring
// ../vite_sw.config.ts. Run after building the page: see "build:browser" in package.json.
export default mergeConfig(base, defineConfig({
	build: {
		emptyOutDir: false,
		rollupOptions: {
			input: { sw: fileURLToPath(new URL('./browser/sw.js', import.meta.url)) },
			output: { entryFileNames: '[name].js', codeSplitting: false },
		},
	},
}));
