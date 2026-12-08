import {coreRepo} from "./webstrates/coreRepo.js";
await import("es-module-shims")

const Automerge = coreRepo.AutomergeRepo;
window.Automerge = Automerge;
window.AutomergeCore = Automerge.Automerge;

// The import map the service worker served this page with (see reloadIfServedWithoutImportMap).
// Read before the strate replaces the document.
const servedImportMap = (() => {
	try {
		return JSON.parse(document.querySelector('script[type="importmap"]')?.textContent || '{}');
	} catch (error) {
		return {};
	}
})();

// The app's folder ("/" or e.g. "/~someone/mywebstrates/"): main.js is built into it (in the dev
// server, index.js is served from it).
// (Not new URL('./', import.meta.url): Vite would take that for a file to bundle.)
const APP_BASE = new URL(import.meta.url).pathname.replace(/[^/]*$/, '');

const documentProxyObj = {};
const documentProxy = new Proxy(document, documentProxyObj);
window.documentProxy = documentProxy;

import {coreEvents} from "./webstrates/coreEvents.js";
import {coreDOM} from './webstrates/coreDOM.js';
import {corePopulator} from "./webstrates/corePopulator.js";
import {coreMutation} from './webstrates/coreMutation.js';
import {coreOpCreator} from './webstrates/coreOpCreator.js';
import {coreDocument} from './webstrates/coreDocument.js';
import {coreOpApplier} from './webstrates/coreOpApplier.js';
import './webstrates/coreAssets.js';
import {coreUtils} from './webstrates/coreUtils.js';
import {corePathTree} from "./webstrates/corePathTree.js";
import {coreJsonML} from "./webstrates/coreJsonML";
import {coreFederation} from "./webstrates/coreFederation";
import * as setimmediate from "setimmediate";
import {globalObject} from "./webstrates/globalObject.js";
import {loadedEvent} from "./webstrates/loadedEvent.js";
import {protectedMode} from "./webstrates/protectedMode";
import "./webstrates/domEvents";
import "./webstrates/transclusionEvent";
import {signaling} from "./webstrates/signaling";
import "./webstrates/clientManager";
import {userObject} from "./webstrates/userObject";
import "./webstrates/data";
import "./webstrates/peerHandler";
import {versioning} from "./webstrates/coreVersioning";
import {coreVersions} from "./webstrates/coreVersions.js";
import "./webstrates/cache";
import "./webstrates/importMap";
import "./webstrates/importExport";
import {signalStream} from "./webstrates/signalStream";
import {cookies} from "./webstrates/cookies";
import {databaseErrors} from "./webstrates/databaseErrors";
import "./webstrates/dataSaved.js";
import "./webstrates/newWebstrates.js";
import {coreResync} from "./webstrates/coreResync";

coreDOM.setDocuments(documentProxy, document, documentProxyObj);
coreUtils.setAppBase(APP_BASE);

corePopulator.setDocument(documentProxy);
coreMutation.setDocument(documentProxy);
coreOpCreator.setDocument(documentProxy);
coreDocument.setDocument(documentProxy);
coreOpApplier.setDocument(documentProxy);
coreUtils.setDocument(documentProxy);
corePathTree.setDocument(documentProxy);
coreJsonML.setDocument(documentProxy);
protectedMode.setDocument(documentProxy);
coreResync.setDocument(documentProxy);

window.config = {};
// As upstream: <transient> elements and elements with a `transient` attribute (except <html>) are
// not persisted. Only elements can match a selector, so other nodes are never transient here.
window.config.isTransientElement = (DOMNode) => DOMNode.nodeType === Node.ELEMENT_NODE
	&& DOMNode !== document.documentElement
	&& DOMNode.matches('transient, [transient]');
// The `transient` attribute itself is transient too: synced onto a persisted element, it would make
// the element transient on the next load, while the document still has it. `__proto__` cannot be
// stored as an attribute in the document (assigning it sets the prototype), so it is not persisted.
window.config.isTransientAttribute = (DOMNode, attributeName) => attributeName === 'transient'
	|| attributeName === '__proto__'
	|| attributeName.startsWith('transient-');
window.config.peerConnectionConfig = {
	'iceServers': [
		{ urls: 'stun:stun.services.mozilla.com' },
		{ urls: 'stun:stun.l.google.com:19302' }
	]
}
window.config.attributeValueDiffing = false;

window.assetHandles = [];
window.cacheHandles = [];
const automerge = {}
let _automerge = {};
setupAutomergeObject();

coreEvents.triggerEvent('allModulesLoaded');


async function installServiceWorker() {
	return new Promise((resolve, reject) => {
		// Only a service worker for the app's folder counts: other sites on the same origin may
		// have their own.
		navigator.serviceWorker.getRegistrations().then((registrations) => {
			if (registrations.some((registration) => new URL(registration.scope).pathname === APP_BASE)) {
				resolve();
			} else {
				console.log("Installing service worker")
				navigator.serviceWorker.register(`${APP_BASE}service-worker.js`,{
					type: "module",
					scope: APP_BASE,
				}).then(
					(registration) => {
						resolve();
					},
					(error) => {
						console.error(`Service worker registration failed: ${error}`, error);
						reject(error);
					},
				);
			}
		});
	});
}

async function initializeRepo() {
	const repo = await coreRepo.createRepo({ role: "page" });
	// repo.id is unique per page; the backend peer ID is not (several repos may share a signer).
	coreEvents.triggerEvent('peerIdReceived', {id: repo.id});

	let remoteHost = coreUtils.getLocationObject().remoteHost;
	if (remoteHost) {
		coreFederation.addSyncServerToRepo(coreUtils.syncServerUri(remoteHost), repo);
	}

	return repo
}

// Borrowed from trail-runner
async function setupMessageChannel(repo) {
	if (!(await coreRepo.connectToServiceWorker(repo))) {
		console.log("No service worker is controlling this tab right now.")
		return
	}

	navigator.serviceWorker.addEventListener("message", (event) => {
		if (event.data.type == 'ASSET_REQUEST') {
			let asset;
			for (let a of automerge.contentDoc.assets) {
				if (a.fileName == event.data.fileName) {
					asset = a;
					break;
				}
			}
			event.ports[0].postMessage({type: 'ASSET_RESPONSE', asset: asset});
		}
		if (event.data.type == 'CACHE_REQUEST') {
			let cacheItem;
			if (automerge.contentDoc.cache && automerge.contentDoc.cache[event.data.url]) cacheItem = automerge.contentDoc.cache[event.data.url];
			event.ports[0].postMessage({type: 'CACHE_RESPONSE', cacheItem: cacheItem});
		}
	})
}

try {
	await installServiceWorker();
} catch (error) {
	// E.g. "Failed to access storage" in a private window, or with site data blocked: the app
	// cannot work without the service worker and IndexedDB, so say so instead of hanging.
	document.body.innerHTML = generateLoadingPage();
	document.querySelector("#message").textContent = "MyWebstrates cannot store data in this browser window, "
		+ "so it cannot run here. This happens in private windows of some browsers, and when site data "
		+ "is blocked for this site. Open it in a normal window, or allow site data for this site.";
	document.querySelector(".spinner").style.display = "none";
	throw error;
}
const repo = await initializeRepo()
_automerge.repo = repo;
self.Automerge = Automerge;
// Before any lookup: documents the page does not have yet are found through the service worker.
await setupMessageChannel(repo);

// Paths are relative to the app's folder, which may itself contain "s/" (e.g. /~clemens/...).
const localPathname = window.location.pathname.startsWith(APP_BASE)
	? window.location.pathname.slice(APP_BASE.length) : '';
let match = localPathname.match(/^s\/(.+)/);
if (match) {
	let documentId = coreUtils.getLocationObject().webstrateId;
	let rootHandle;
	document.body.innerHTML = generateLoadingPage();
	try {
		console.log("Looking up strate...")
		rootHandle = await repo.find(`automerge:${documentId}`);
	} catch (e) {
		console.log("Failed to load strate document from Automerge");
		document.querySelector("#message").innerHTML = "Could not find strate.";
		document.querySelector(".spinner").style.display = "none";
		console.log(e);
		throw e;
	}
	let timeout = setTimeout(() => {
		document.querySelector("#message").innerHTML = "Could not find strate.";
		document.querySelector(".spinner").style.display = "none";
	}, 5000);
	let rootDoc = await rootHandle.doc();
	clearTimeout(timeout);
	await reloadIfServedWithoutImportMap(repo, rootHandle, rootDoc);
	document.querySelector("#message").remove();
	let contentHandle;
	let contentDoc;
	if (rootDoc.content) {
		contentHandle = await repo.find(`automerge:${rootDoc.content}`);
		contentDoc = await contentHandle.doc();
	}
	if (!contentHandle) {
		console.warn("Legacy strate: No content handle found, using main handle as content handle. Use webstrate.migrate() to migrate to the new format.");
		contentHandle = rootHandle;
		contentDoc = rootDoc;
	}
	// /s/{id}/{tagOrVersion}/: an old version, shown as it was (static mode).
	const { staticMode, tagOrVersion } = coreUtils.getLocationObject();
	if (staticMode) {
		try {
			const version = await coreVersions.resolve(repo, rootDoc, contentHandle, tagOrVersion);
			contentDoc = coreVersions.docAt(version);
			versioning.staticVersion = version;
		} catch (e) {
			document.body.innerHTML = generateLoadingPage();
			document.querySelector("#message").textContent = `Could not find version ${tagOrVersion}.`;
			document.querySelector(".spinner").style.display = "none";
			throw e;
		}
	}
	_automerge.contentHandle = contentHandle;
	_automerge.rootHandle = rootHandle;
	_automerge.contentDoc = contentDoc;
	_automerge.rootDoc = rootDoc;

	await setupSyncServers();
	await setupAssetHandles();
	await setupCacheHandles();
	await setupWebstrates();
} else if (localPathname === '' && /^\?s\/.+/.test(window.location.search)) {
	// A link of the form {folder}/?s/{id}/ (works before the service worker is installed).
	setTimeout(() => {
		window.location = APP_BASE + window.location.search.slice(1);
	}, 500);
} else {
	document.querySelector("#content").innerHTML = `<strong>Client is installed</strong><br><br>\
		<a href="${APP_BASE}new">Create a new blank webstrate.</a><br>\
		<a href="${APP_BASE}new?editable">Create a new blank <em>editable</em> webstrate.</a><br>\
		<a href="${APP_BASE}new?prototypeUrl=https://cdn.jsdelivr.net/gh/Webstrates/Codestrates-v2@master/prototypes/web.zip">Create a new codestrate.</a><br>`;
}

/**
 * Reloads the page once if it was served without (part of) the strate's import map. The service
 * worker builds the map from the strate, but on a first visit it may not have the strate yet: it
 * does not look strates up through sync servers, the page does. Browsers that apply import maps
 * added later (Chrome) mostly hide this; Firefox fails on the first bare import.
 */
async function reloadIfServedWithoutImportMap(repo, rootHandle, rootDoc) {
	const importMap = rootDoc?.meta?.importMap;
	if (!importMap) return;
	const differs = (wanted = {}, served = {}) => Object.entries(wanted)
		.some(([key, value]) => JSON.stringify(served[key]) !== JSON.stringify(value));
	if (!differs(importMap.imports, servedImportMap.imports) && !differs(importMap.scopes, servedImportMap.scopes)) return;

	// Once per strate and session, in case the reloaded page still does not get the map.
	const reloadKey = `importMapReload:${rootHandle.documentId}`;
	try {
		if (sessionStorage.getItem(reloadKey)) return;
		sessionStorage.setItem(reloadKey, '1');
	} catch (error) {
		return;
	}
	console.log('Reloading: the page was served without the strate\'s import map.');
	// The service worker reads the strate from the storage it shares with this page.
	await repo.flush([rootHandle.documentId]);
	location.reload();
	await new Promise(() => {}); // Do not start the strate in this page.
}

function setupSyncServers() {
	let rootDoc = automerge.rootDoc;
	if (!rootDoc.meta || !rootDoc.meta.federations) return;
	let syncServers = rootDoc.meta.federations;
	if (syncServers) {
		syncServers.forEach((server) => {
			globalObject.publicObject.addSyncServer(server);
		})
	}
}

async function setupAssetHandles() {
	let contentDoc = automerge.contentDoc;
	if (!contentDoc.assets) return;
	for (let asset of contentDoc.assets) {
		let assetHandle = await (await repo).find(`automerge:${asset.id}`);
		window.assetHandles.push(assetHandle);
	}
}

async function setupCacheHandles() {
	let contentDoc = automerge.contentDoc;
	if (!contentDoc.cache) return;
	for (let cached in contentDoc.cache) {
		let cachedHandle = await (await repo).find(`automerge:${contentDoc.cache[cached]}`);
		window.cacheHandles.push(cachedHandle);
	}
}

function setupAutomergeObject() {
	window.automerge = automerge;
	Object.defineProperty(automerge, "rootHandle", {
		get: () => _automerge.rootHandle,
		set: () => {throw new Error("Cannot set handle")}
	});
	Object.defineProperty(automerge, "rootDoc", {
		get: () => _automerge.rootDoc,
		set: () => {throw new Error("Cannot set doc")}
	});
	Object.defineProperty(automerge, "contentHandle", {
		get: () => _automerge.contentHandle,
		set: () => {throw new Error("Cannot set handle")}
	});
	Object.defineProperty(automerge, "contentDoc", {
		get: () => _automerge.contentDoc,
		set: () => {throw new Error("Cannot set doc")}
	});
	Object.defineProperty(automerge, "repo", {
		get: () => _automerge.repo,
		set: () => {throw new Error("Cannot set repo")}
	});
}


async function setupWebstrates() {
	let contentDoc = automerge.contentDoc;
	if (coreUtils.getLocationObject().staticMode) {
		// An old version is shown, but not edited or updated (as upstream). Version 0, from before
		// the strate was created, has no DOM.
		coreEvents.triggerEvent('receivedDocument', contentDoc, { static: true });
		automerge.rootHandle.on('change', (change) => {
			_automerge.rootDoc = change.doc;
		});
		// Transcluded strates are other strates, not part of the version: their relative addresses
		// mean what they mean in the live strate, one level up from /s/{id}/{version}/.
		const dom = Array.isArray(contentDoc.dom)
			? coreUtils.resolveFrameSources(contentDoc.dom, new URL('../', location.href).href) : coreVersions.EMPTY_DOM;
		await corePopulator.populate(coreDOM.externalDocument, { ...contentDoc, dom });
		return;
	}
	coreOpApplier.listenForOps();
	coreEvents.triggerEvent('receivedDocument', contentDoc, { static: false });
	corePopulator.populate(coreDOM.externalDocument, contentDoc).then(async => {
		coreMutation.emitMutationsFrom(coreDOM.externalDocument);
		coreOpCreator.emitOpsFromMutations();
		coreDocument.subscribeToOps();
		const targetElement = coreDOM.externalDocument.childNodes[0];
		coreOpApplier.setRootElement(targetElement);

		automerge.contentHandle.on( 'change', (change) => {
			// Updated first, so a change that cannot be applied to the DOM does not leave it stale.
			_automerge.contentDoc = change.doc;
			if (!window.suppressChanges) {
				let patches = change.patches;
				coreDocument.handlePatches(patches, change.doc);
			}
		});

		automerge.rootHandle.on('change', (change) => {
			_automerge.rootDoc = change.doc;
		});

		// Ephemeral messages might be sent multiple times, so we need to deduplicate them.
		let messageMap = new Map();
		automerge.rootHandle.on('ephemeral-message', (messageObj) => {
			let message = messageObj.message;
			if (!message.uuid) return;
			if (!messageMap.has(message.uuid)) {
				// originId is the sending repo's id, i.e. the sender's clientId.
				coreEvents.triggerEvent('message', message, messageObj.originId);
				messageMap.set(message.uuid, Date.now());
			}
		});
		// We clear out seen messages every 10 seconds.
		setInterval(() => {
			let now = Date.now();
			for (let [uuid, timestamp] of messageMap) {
				if (now - timestamp > 10000) {
					messageMap.delete(uuid);
				}
			}
		}, 10000);
	})
}

function generateLoadingPage() {
	return `
<p id="message">Looking up strate...</p>
<div class="spinner"></div>
<style type="text/css" media="screen">
body {
	font-family: sans-serif;
	font-weight: 200;
	-webkit-font-smoothing: antialiased;
	text-align: center;
	margin-top: 15%;
	animation: fadein 1s;
}
@keyframes fadein {
	0% { opacity: 0; }
	100% { opacity: 1; }
}
.spinner {
	width: 40px;
	height: 40px;
	margin: 0 auto;
	background-color: #31a46f;
	animation: rotateplane 1.2s infinite ease-in-out;
}
@keyframes rotateplane {
	0% { transform: perspective(120px) rotateX(0deg) rotateY(0deg); }
	50% { transform: perspective(120px) rotateX(-180.1deg) rotateY(0deg); }
	100% { transform: perspective(120px) rotateX(-180deg) rotateY(-179.9deg); }
}
</style>
	`
}


