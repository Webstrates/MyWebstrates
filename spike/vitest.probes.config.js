import { defineConfig } from 'vitest/config';

// Exploratory probes (print behaviour rather than assert it): npx vitest run -c vitest.probes.config.js
export default defineConfig({
	test: {
		include: ['probes/**/*.test.js'],
		testTimeout: 30000,
	},
});
