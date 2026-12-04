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
