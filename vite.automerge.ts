// Vite settings for Automerge and Subduction, shared by vite.config.ts and vite_sw.config.ts.
//
// Every import of the Automerge packages resolves to its "slim" entry, which does not load WASM
// by itself: webstrates/coreRepo.js initialises both engines from inlined base64 once, and a
// second copy of a WASM engine would be both large and broken (two instances).

const slim = (name: string) => ({
    find: new RegExp(`^${name.replace("/", "\\/")}$`),
    replacement: `${name}/slim`,
});

export const automergeAliases = [
    slim("@automerge/automerge"),
    slim("@automerge/automerge-repo"),
    slim("@automerge/subduction"),
];

// For the dev server: pre-bundling would break the WASM packages, but their CommonJS
// dependencies still need it.
export const automergeOptimizeDeps = {
    exclude: [
        "@automerge/automerge",
        "@automerge/automerge-repo",
        "@automerge/automerge-repo-subduction",
        "@automerge/automerge-repo-subduction-storage-indexeddb",
        "@automerge/automerge-repo-subduction-network-websocket",
        "@automerge/subduction",
    ],
    include: ["eventemitter3", "debug", "bs58check", "cbor-x"],
};
