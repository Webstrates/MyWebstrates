import { resolve } from "path"
import { existsSync, readdirSync } from "fs"
import { defineConfig } from "vite"
import { replaceCodePlugin } from "vite-plugin-replace";
import { FILES_TO_CACHE } from "./filesToCache.js";
import { automergeAliases, automergeOptimizeDeps } from "./vite.automerge";

/** Fails the build when FILES_TO_CACHE and the main build's output (dist/) disagree. */
const checkFilesToCache = () => ({
    name: "check-files-to-cache",
    closeBundle() {
        const dist = resolve(__dirname, "dist");
        const missing = FILES_TO_CACHE.filter((file) => !existsSync(resolve(dist, file)));
        const unlisted = readdirSync(dist).filter((file) =>
            file.endsWith(".js") && !file.startsWith("service-worker") && !FILES_TO_CACHE.includes(file));
        const problems = [
            missing.length ? `not in dist/: ${missing.join(", ")}` : "",
            unlisted.length ? `not cached: ${unlisted.join(", ")}` : "",
        ].filter(Boolean);
        if (problems.length === 0) return;
        const message = `filesToCache.js does not match the build (${problems.join("; ")}). Update it and bump CACHE_NAME.`;
        // In watch mode the main build may still be running, so only warn.
        if (this.meta.watchMode) this.warn(message);
        else this.error(message);
    },
});

export default defineConfig({
    base: "./",

    build: {
        target: "esnext",
        emptyOutDir: false,
        sourcemap: true,
        rollupOptions: {
            input: {
                "service-worker": resolve(__dirname, "service-worker.js"),
            },
            output: {
                entryFileNames: `[name].js`,
                chunkFileNames: `[name].js`,
                assetFileNames: `[name].[ext]`,
            },
        },
        minify: false,
    },
    resolve: {
        alias: automergeAliases,
    },
    optimizeDeps: {
        esbuildOptions: { target: "esnext" },
        ...automergeOptimizeDeps,
    },
    plugins: [
    checkFilesToCache(),
    replaceCodePlugin({
      replacements: [
        { /** Fix Firefox not supporting modules in SW **/
          from: "import.meta.url",
          to: "location.origin",
        },
      ],
    }),
    ],
    define: { "process.env": {} },
})
