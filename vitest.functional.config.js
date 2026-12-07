import { defineConfig } from 'vitest/config';

// Browser functional tests against the production build: npm run test:functional
export default defineConfig({
	test: {
		include: ['test/functional/**/*.test.js'],
		testTimeout: 30000,
		hookTimeout: 90000,
		// Each suite launches its own Chrome and static server; keep the load reasonable.
		maxWorkers: 2,
		// safaridriver allows one session at a time.
		fileParallelism: process.env.MWS_TEST_BROWSER !== 'safari',
	},
});
