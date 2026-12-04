import { resolve } from "path";
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import { automergeAliases, automergeOptimizeDeps } from "./vite.automerge";


export default defineConfig({
    base: "./",

    build: {
        target: "esnext",
        sourcemap: true,
        rollupOptions: {
            input: {
                "main": resolve(__dirname, "index.html"),
                "P2PSetup": resolve(__dirname, "p2p/P2PSetup.html"),
            },
            output: {
                entryFileNames: `[name].js`,
                chunkFileNames: `[name].js`,
                assetFileNames: `[name].[ext]`,
                // The service worker caches the build by file name (FILES_TO_CACHE), so the
                // chunk with Automerge (shared by main and P2PSetup) gets a fixed name instead
                // of one Rollup derives from whichever module it happens to start with.
                manualChunks: (id) =>
                    id.includes("/node_modules/@automerge/")
                    || id.endsWith("/webstrates/coreRepo.js")
                    || id.endsWith("/webstrates/messagePortTransport.js")
                        ? "automerge"
                        : undefined,
            },
        },
        minify: false
    },
    resolve: {
        alias: automergeAliases,
    },
    optimizeDeps: {
        esbuildOptions: { target: "esnext" },
        ...automergeOptimizeDeps,
    },

    define: { "process.env": {} },

    test: {
        // spike/ has its own dependencies (automerge-repo 3 beta) and vitest config; the browser
        // tests in test/functional/ need a build: npm run test:functional.
        exclude: [...configDefaults.exclude, "spike/**", "test/functional/**"],
    },
})
