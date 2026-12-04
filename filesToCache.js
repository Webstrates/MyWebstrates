'use strict';

// Files the service worker caches on install and serves from its cache. These are build output
// names, so vite_sw.config.ts checks them against dist/ and fails the build when they drift
// (a missing file makes the install fail; an unlisted chunk breaks offline loading).
// Changing this list requires bumping CACHE_NAME in service-worker.js.
export const FILES_TO_CACHE = [
	"automerge.js",
	"automerge.js.map",
	"es-module-shims.js",
	"es-module-shims.js.map",
	"index.html",
	"preload-helper.js",
	"preload-helper.js.map",
	"P2PSetup.js",
	"P2PSetup.js.map",
	"main.js",
	"main.js.map",
	"favicon.ico",
	"local-first.png",
	"mywebstrates.png",
	"p2p/P2PSetup.html",
	"vite.svg"
];
