import { resolve } from "path";
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import { replaceCodePlugin } from "vite-plugin-replace";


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
                    id.includes("/node_modules/@automerge/") || id.endsWith("/webstrates/coreRepo.js")
                        ? "automerge"
                        : undefined,
            },
        },
        minify: false
    },
    optimizeDeps: {
        esbuildOptions: { target: "esnext" },
    },
    plugins: [
    replaceCodePlugin({
      replacements: [
        { /** Ensure dependencies use slim automerge imports to avoid loading WASM twice **/
          from: "from \"@automerge/automerge\";",
          to: "from \"@automerge/automerge/slim\";",
        },
        { /** Ensure dependencies use slim automerge-repo imports **/
          from: "from \"@automerge/automerge-repo\";",
          to: "from \"@automerge/automerge-repo/slim\";",
        },
      ],
    }),
    ],

    define: { "process.env": {} },

    test: {
        // spike/ has its own dependencies (automerge-repo 3 beta) and vitest config; the browser
        // tests in test/functional/ need a build: npm run test:functional.
        exclude: [...configDefaults.exclude, "spike/**", "test/functional/**"],
    },
})
