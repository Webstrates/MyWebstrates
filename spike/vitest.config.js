import { defineConfig } from 'vitest/config';

// Standalone config so vitest does not pick up ../vite.config.ts.
export default defineConfig({
	test: {
		include: ['test/**/*.test.js'],
		testTimeout: 15000,
	},
});
