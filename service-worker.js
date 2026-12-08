import {coreRepo} from "./webstrates/coreRepo";
import {FILES_TO_CACHE} from "./filesToCache.js";
import {storageMigration} from "./webstrates/storageMigration.js";
import { ZipReader, BlobReader, BlobWriter } from "@zip.js/zip.js";
import mime from 'mime';
import {coreUtils} from "./webstrates/coreUtils";
import jsonmlTools from "jsonml-tools";
import { md5 } from 'js-md5';
import {coreVersions} from "./webstrates/coreVersions.js";
import {strateZip} from "./webstrates/strateZip.js";
import {prototypes} from "./webstrates/prototypes.js";
try {
const AutomergeRepo = coreRepo.AutomergeRepo;
const Automerge = AutomergeRepo.Automerge;

const CACHE_NAME = "v672";

// Under the Vite dev server (npm run dev) the app is served from source: nothing is precached, app
// files come from the dev server, and strate pages load index.js instead of the built main.js.
// Vite sets this to false in the build.
const DEV_SERVER = import.meta.env.DEV;

// The app's folder: "/" or e.g. "/~someone/mywebstrates/" (the service worker's scope). Routes are
// matched relative to it, and requests outside it (other sites on the same origin) are left alone.
const BASE = new URL(self.registration.scope).pathname;

/** The path and query of a URL relative to the app's folder (starting with "/"), or null. */
const localPath = (url) => {
	const parsed = new URL(url);
	if (parsed.origin !== self.location.origin || !parsed.pathname.startsWith(BASE)) return null;
	return '/' + parsed.pathname.slice(BASE.length) + parsed.search;
};

const stratesWithCache = new Map();

// The {id}@{remote} part of a strate URL.
const STRATE_REGEX = /^(?<id>[a-zA-Z0-9._-]+)(?:@(?<remote>[a-zA-Z0-9.:-]+))?$/;

const SELF_CLOSING_TAGS = ['area', 'base', 'br', 'col', 'embed', 
	'hr', 'img', 'input', 'keygen', 'link', 'menuitem', 
	'meta', 'param', 'source', 'track', 'wbr'];

let migratedOnThisStart = false;

async function initializeRepo() {
	console.log("Initializing repo in service worker");
	const repo = await coreRepo.createRepo({
		role: "service-worker",
		// Copy documents stored by automerge-repo 2 before any page can ask for them.
		beforeReady: async (repo) => {
			const result = await storageMigration.migrateOnce(repo);
			migratedOnThisStart = !result.alreadyDone && result.migrated.length > 0;
		},
	});


	console.log("Completed repo in service worker");
	return repo
}

const repo = initializeRepo()
const serviceWorkerChannel = coreRepo.createServiceWorkerChannel(repo);

// put it on the global context for interactive use
repo.then((r) => {
	self.repo = r
	self.Automerge = AutomergeRepo
})

const addResourcesToCache = async (resources) => {
	const cache = await caches.open(CACHE_NAME);
	await cache.addAll(resources);
};


self.addEventListener("install", (event) => {
	console.log("Installing service worker")
	if (!DEV_SERVER) {
		event.waitUntil(
			addResourcesToCache(FILES_TO_CACHE),
		);
	}
	self.skipWaiting()
})

self.addEventListener("message", async (event) => {
	if (serviceWorkerChannel.handleMessage(event)) {
		return;
	} else if (event.data && event.data.type === "FEDERATE") {
		const url = event.data.host
		addSyncServer(url);
	}
});

const syncServers = coreRepo.createSyncServers(repo);
async function addSyncServer(url) {
	await syncServers.add(url);
}
self.addSyncServer = addSyncServer

// The service worker holds every strate on this device, so it syncs a strate with a sync server
// only if the strate uses that server: the server in its URL (/s/{id}@{server}/) or one of its
// federations. Only the strate's own documents are shared with them
// (coreRepo.createSyncServers().share); other strates never reach those servers.

/** The sync server URI of a strate's {id}@{remote} part, or undefined. */
const serverUriOf = (strate) => {
	const remote = strate.split('@')[1]?.split('/')[0];
	return remote ? coreUtils.syncServerUri(remote) : undefined;
};

/**
 * Shares one strate's documents with its sync servers, as they become known: first the root
 * document with the server in the URL (connecting to it, so the root can be looked up there),
 * then the servers and documents the root and content documents name.
 */
function strateSharing(documentId, serverUri) {
	const uris = new Set(serverUri ? [serverUri] : []);
	const ids = new Set([documentId]);
	const shareAll = () => Promise.all([...uris].map((uri) => syncServers.share(uri, [...ids])));
	return {
		/**
		 * Waits until a document found through the strate's servers has their latest changes (if
		 * it has servers): found through a peer, a document may lack them at first.
		 */
		async caughtUp(handle) {
			if (uris.size) await coreRepo.whenCaughtUp(handle);
		},
		/** Before looking the root document up. */
		async root() {
			if (!serverUri) return;
			await shareAll();
			await addSyncServer(serverUri);
		},
		/** The root document's federations, content documents (also archived ones), assets and cached files. */
		async rootDoc(rootDoc) {
			if (!rootDoc) return;
			for (const host of rootDoc.meta?.federations ?? []) {
				const uri = coreUtils.syncServerUri(host.replace(/(^\w+:|^)\/\//, ''));
				if (uris.has(uri)) continue;
				uris.add(uri);
				// Not awaited: a federation that is down must not hold up the response.
				addSyncServer(uri).catch(() => {});
			}
			for (const id of [rootDoc.content,
				...(rootDoc.meta?.archive ?? []).map((archived) => archived.contentDoc),
				...Object.values(rootDoc.meta?.tags ?? {}).map((tag) => tag.contentDocId)]) {
				if (id) ids.add(id);
			}
			// A legacy strate keeps its content in the root document.
			await this.contentDoc(rootDoc);
		},
		/** A content document's (or a version's) assets and cached files. */
		async contentDoc(contentDoc) {
			for (const id of [...(contentDoc?.assets ?? []).map((asset) => asset.id), ...Object.values(contentDoc?.cache ?? {})]) {
				if (id) ids.add(id);
			}
			await shareAll();
		},
	};
}

/** A strate's root and content documents, looked up through its server if it names one. */
async function findStrate(strate) {
	const documentId = strate.split('@')[0].split('-').pop();
	const sharing = strateSharing(documentId, serverUriOf(strate));
	await sharing.root();
	const rootHandle = await (await repo).find(`automerge:${documentId}`);
	await sharing.caughtUp(rootHandle);
	const rootDoc = await rootHandle.doc();
	await sharing.rootDoc(rootDoc);
	const contentHandle = rootDoc.content ? await (await repo).find(`automerge:${rootDoc.content}`) : rootHandle;
	await sharing.caughtUp(contentHandle);
	const contentDoc = await contentHandle.doc();
	await sharing.contentDoc(contentDoc);
	return { rootHandle, rootDoc, contentHandle, contentDoc };
}

async function clearOldCaches() {
	const cacheWhitelist = [CACHE_NAME]
	const cacheNames = await caches.keys()
	const deletePromises = cacheNames.map((cacheName) => {
		if (!cacheWhitelist.includes(cacheName)) {
			return caches.delete(cacheName)
		}
	})
	await Promise.all(deletePromises)
}

self.addEventListener("activate", (event) => {
	console.log("Activating service worker.")
	const activation = (async () => {
		await clearOldCaches()
		await clients.claim()
	})()
	event.waitUntil(activation)
	// Not inside waitUntil: the reloads are fetched through this worker, and fetch events wait
	// until activation has finished.
	activation.then(reloadPagesAfterMigration).catch((error) => console.error("Reloading pages after the migration failed", error))
})

// Pages that were open when this version took over still run the automerge-repo 2 app and write
// to its database. After migrating, reload them into this version and migrate once more to pick
// up what they wrote in the meantime (importing merges, so repeating it is safe).
async function reloadPagesAfterMigration() {
	const migratedRepo = await repo;
	if (!migratedOnThisStart) return;
	const windows = await clients.matchAll({ type: "window" });
	console.log(`Reloading ${windows.length} page(s) from the previous version`);
	await Promise.all(windows.map((client) => client.navigate(client.url).catch((error) => console.warn("Could not reload", client.url, error))));
	await storageMigration.migrate(migratedRepo);
}

self.addEventListener("fetch", (event) => {
	const local = localPath(event.request.url);
	// Handle / -> index.html
	if (!DEV_SERVER && local === '/') {
		event.respondWith((async () => {
			return await caches.match('index.html');
		})())
		return;
	}
	// First we will check if it is a remote URL that is being fetched.
	if (self.location.origin !== (new URL(event.request.url)).origin) {
		let fetchPromise = handleRemoteFetch(event);
		if (!fetchPromise) return;
		event.respondWith(fetchPromise);
	} else if (local === null || !(local.startsWith("/new")
		|| local.startsWith("/s/")
		|| local.startsWith("/p2p")
		|| (!DEV_SERVER && FILES_TO_CACHE.includes(local.slice(1))))) {
		return;
	} else {
		event.respondWith(handleLocalFetch(event));
	}
});

async function generateCacheResponse(documentId) {
	let dataDocHandle = await (await repo).find(`automerge:${documentId}`);
	let dataDoc = await dataDocHandle.doc();
	const arrayBuffer = dataDoc.data;
	let headers = new Headers();
	for (let header in dataDoc.headers) {
		headers.set(header, dataDoc.headers[header]);
	}
	return new Response(arrayBuffer, {headers: headers});
}

function handleRemoteFetch(event) {
	// We now check if the webstrate has caching enabled
	let strateWithCaching = stratesWithCache.get(event.clientId);
	if (strateWithCaching) {
		let cacheDoc = async () => {
			const clientsList = await clients.matchAll({ includeUncontrolled: true, type: 'window' });
			const targetClient = clientsList.find(client => client.url.includes(strateWithCaching));
			const messageChannel = new MessageChannel();
			let getCacheItem = function() {
				return new Promise((resolve, reject) => {
					targetClient.postMessage({
						type: 'CACHE_REQUEST',
						url: event.request.url
					}, [messageChannel.port2]);
					messageChannel.port1.onmessage = (event) => {
						if (event.data.type === 'CACHE_RESPONSE') {
							resolve(event.data.cacheItem);
						}
					}
				});
			}
			const cacheItem = await getCacheItem();
			if (cacheItem) {
				return await generateCacheResponse(cacheItem);
			}
			// If it does, we fetch the strate document
			let docHandle = await (await repo).find(`automerge:${strateWithCaching}`);
			let doc = await docHandle.doc()
			if (doc.content) {
				docHandle = await (await repo).find(`automerge:${doc.content}`);
				doc = await docHandle.doc();
			}
			if (doc && !doc.cache) {
				// If a cache hasn't been built yet, we will create one with the first URL that's being requested
				let dataDocHandle = await createDataDoc(event.request)
				if (dataDocHandle) {
					let cache = {};
					cache[event.request.url] = dataDocHandle.documentId;
					await coreRepo.change(docHandle, d => d.cache = cache);
				}
				//return newResponse;
			} else if (doc && doc.cache && !doc.cache[event.request.url]) {
				// if the cache exists, but the file hasn't been cached, we cache it
				let dataDocHandle = await createDataDoc(event.request);
				if (dataDocHandle) {
					await coreRepo.change(docHandle, d => d.cache[event.request.url] = dataDocHandle.documentId);
				}
			}
			doc = await docHandle.doc();
			let dataDocId = doc.cache[event.request.url];
			return await generateCacheResponse(dataDocId);
		};
		return cacheDoc();
	}
	return;
}

async function handleLocalFetch(event) {
	const url = new URL(event.request.url);
	const responseFromCache = await caches.match(event.request);
	if (responseFromCache) return responseFromCache;
	// Routes are relative to the app's folder (BASE).
	const local = localPath(event.request.url);
	// The P2P page's files are linked relative to p2p/, so it is served there (at /p2p they would
	// resolve one folder too high when the app is not at the domain's root).
	if (local === "/p2p") return Response.redirect(`${BASE}p2p/`);
	let p2pMatch = local.startsWith("/p2p");
	if (p2pMatch) return await handleP2PMatch();
	let assetsMatch = url.searchParams.has("assets");
	if (assetsMatch) return await handleAssetsMatch(event, url);
	let newMatch = local.match(/^(\/new)(:?\?(?<option>[a-zA-Z0-9_-]+)(?:)(?:=(?<value>.+)?)?)?/);
	if (newMatch) return await handleNewMatch(event, newMatch);
	// /s/{id}/{tagOrVersion}/: a version of the strate, and its assets below it. Versions and tags
	// contain no periods; asset names (and the zips assets are served from) do.
	const versionMatch = local.match(/^\/s\/([^\/?]+)\/([A-Za-z0-9_-]+)\/(.*)$/);
	if (versionMatch) {
		const [, strate, tagOrVersion, rest] = versionMatch;
		if (rest && !rest.startsWith('?')) return await handleAssetMatch(event, [null, strate, rest], tagOrVersion);
		const strateMatch = strate.match(STRATE_REGEX);
		if (strateMatch) return await handleStrateMatch(event, strateMatch, tagOrVersion);
	}
	let assetMatch = local.match("^/s/([^\\/]+)/(.+)");
	if (assetMatch && !(assetMatch[2] && assetMatch[2].startsWith('?'))) return await handleAssetMatch(event, assetMatch);
	let urlPart = local;
	let match = urlPart.match(/^\/s\/(?<id>[a-zA-Z0-9._-]+)(?:@(?<remote>[a-zA-Z0-9.:-]+))?\/?(?:\?(?<query>[a-zA-Z0-9_-]+))?/);
	if (match) return await handleStrateMatch(event, match);
}

async function handleAssetsMatch(event, url) {
	const { contentDoc } = await findStrate(url.href.match("/s/([^\\/]+)/")[1]);
	return new Response(JSON.stringify(contentDoc.assets),{
		status: 200,
		statusText: 'OK',
		headers: {
			'Content-Type': 'application/json'
		}
	})
}

async function handleP2PMatch() {
	if (DEV_SERVER) return fetch('p2p/P2PSetup.html');
	const cacheStorage = await caches.open(CACHE_NAME);
	const cachedResponse = await cacheStorage.match("p2p/P2PSetup.html");
	return cachedResponse;
}

async function handleNewMatch(event, newMatch) {
	let jsonML;
	let assets = [];
	if (newMatch) {
		let prototypeZipURL = newMatch?.groups?.value;
		if (newMatch?.groups?.option?.toLowerCase() === 'prototypeurl' && prototypeZipURL) {
			// The zip's index.html is the new strate's DOM, its other files are assets.
			let prototypeZip = await fetch(prototypeZipURL, {credentials: 'same-origin'});
			const prototype = await prototypes.readZip(await repo, await prototypeZip.blob());
			jsonML = prototype.dom;
			assets = prototype.assets;
		}
		let contentEditable =  newMatch?.groups?.option === 'editable' && newMatch?.groups?.value !== 'false';
		const rootHandle = await prototypes.createStrate(await repo, {
			dom: jsonML ? jsonML : generateDOM("New webstrate", contentEditable),
			assets
		});
		let id = rootHandle.documentId;
		await new Promise(r => setTimeout(r, 500));
		return Response.redirect(`${BASE}s/${id}/`);
	}
}

/** Serves an asset of a strate, or (with tagOrVersion) of one of its versions. */
async function handleAssetMatch(event, assetMatch, tagOrVersion) {
	let docId = assetMatch[1].split("@")[0].split("-").pop();
	let filename = decodeURIComponent(assetMatch[2]);
	// Check if it is a zip file
	let path = filename.split('/');
	let isZip = false;
	let isZipDir = false;
	let zipPath;
	if (path[0].endsWith(".zip?dir") || (path[1] && path[1].endsWith("?dir"))) {
		isZip = true;
		isZipDir = true;
		filename = path[0].split('?')[0];
	} else if (path.length > 1 && path[0].endsWith(".zip")) {
			isZip = true;
			filename = path[0];
			zipPath = path.slice(1).join('/');
	}
	const clientsList = await clients.matchAll({ includeUncontrolled: true, type: 'window' });
	// The page asking, if it shows this strate: it may show an older version, with other assets.
	const requestingClient = event.clientId ? await clients.get(event.clientId) : undefined;
	// A version's assets are looked up in the version (pages know their current assets only).
	const targetClient = tagOrVersion !== undefined ? undefined : requestingClient?.url.includes(docId)
		? requestingClient
		: clientsList.find(client => client.url.includes(docId));
	const messageChannel = new MessageChannel();
	let getAsset = function() {
		return new Promise((resolve, reject) => {
			if (!targetClient) {
				resolve(null);
				return;
			}
			targetClient.postMessage({
				type: 'ASSET_REQUEST',
				fileName: filename
			}, [messageChannel.port2]);
			messageChannel.port1.onmessage = (event) => {
				if (event.data.type === 'ASSET_RESPONSE') {
					resolve(event.data.asset);
				}
			}
		});
	}
	const asset = await getAsset();
	let assetId;
	if (!asset) {
		let { rootDoc, contentHandle, contentDoc: doc } = await findStrate(assetMatch[1]);
		if (tagOrVersion !== undefined) {
			try {
				doc = coreVersions.docAt(await coreVersions.resolve(await repo, rootDoc, contentHandle, tagOrVersion));
			} catch (error) {
				return new Response(error.message, {status: 404, statusText: 'No such version'});
			}
		}
		for (let asset of doc.assets ?? []) {
			if (asset.fileName === filename) {
				assetId = asset.id;
			}
		}
	} else {
		assetId = asset.id;
	}
	if (assetId) {
		let assetHandle = await (await repo).find(`automerge:${assetId}`);
		let assetDoc = await assetHandle.doc();
		const uint8Array = assetDoc.data;
		if (isZip && isZipDir) {
			let blob = new Blob([uint8Array], { type: assetDoc.mimetype });
			let blobReader = new BlobReader(blob);
			let zip = new ZipReader(blobReader);
			let entries = await zip.getEntries();
			let result = entries.map(e => e.filename);
			let json = JSON.stringify(result);
			return new Response(json,{
				status: 200,
				statusText: 'OK',
				headers: {
					'Content-Type': 'application/json'
				}
			})
		}
		if (isZip) {
			let blob = new Blob([uint8Array], { type: assetDoc.mimeType });
			let blobReader = new BlobReader(blob);
			let zip = new ZipReader(blobReader);
			let blobWriter = new BlobWriter();
			let entries = await zip.getEntries();
			let entry = entries.find(e => e.filename === zipPath);
			if (entry) {
				const blob = await entry.getData(blobWriter);
				return new Response(blob,{
					status: 200,
					statusText: 'OK',
					headers: {
						'Content-Type': mime.getType(entry.filename)
					}
				})
			} else {
				return new Response("No such asset", {
					status: 404,
					statusText: 'No such asset'
				});
			}
		}
		const blob = new Blob([uint8Array], { type: assetDoc.mimeType });
		return new Response(blob,{
			status: 200,
			statusText: 'OK',
			headers: {
				'Content-Type': assetDoc.mimeType || assetDoc.mimetype
			}
		})
	} else {
		return new Response("No such asset", {
			status: 404,
			statusText: 'No such asset'
		});
	}
}

/**
 * Serves a strate's page, or (with tagOrVersion) one of its versions in static mode, and the
 * ?raw, ?dl, ?copy and ?v= requests for them.
 */
async function handleStrateMatch(event, match, tagOrVersion) {
	let documentId = match.groups.id.split("-").pop(); // Ignore anything before the last dash
	let syncServer = match.groups.remote ? match.groups.remote.split('/')[0] : undefined;
	const params = new URL(event.request.url).searchParams;
	const strateBase = `${BASE}s/${match.groups.id}${match.groups.remote ? '@' + match.groups.remote : ''}/`;
	// /s/{id}/?v={tagOrVersion} is the same as /s/{id}/{tagOrVersion}/ (as upstream).
	if (params.has('v') && tagOrVersion === undefined) {
		const version = params.get('v');
		params.delete('v');
		const query = params.toString();
		return Response.redirect(`${strateBase}${encodeURIComponent(version)}/${query ? '?' + query : ''}`);
	}
	const sharing = strateSharing(documentId, syncServer ? coreUtils.syncServerUri(syncServer) : undefined);
	await sharing.root();
	let rootDocHandle;
	try {
		rootDocHandle = await (await repo).find(`automerge:${documentId}`);
	} catch (error) {
		// Not available (yet): the page itself retries and shows "Could not find strate".
	}
	let rootDoc = rootDocHandle?.doc();
	await sharing.rootDoc(rootDoc);
	// To make it possible to import automerge and automerge-repo we need to add them to the importMap
	// If a user imports them, we want to make sure they get the same instance as running in the client
	// Through globalThis: one of the exports is itself called Automerge, and
	// `export const Automerge = Automerge.Automerge` would refer to itself.
	const reexports = (namespace, global) => Object.keys(namespace)
		.filter((key) => /^[A-Za-z_$][\w$]*$/.test(key) && key !== 'default')
		.map((key) => `export const ${key} = globalThis.${global}.${key};\n`)
		.join('');
	let automergeRepoExports = reexports(AutomergeRepo, 'Automerge');
	let automergeCoreExports = reexports(Automerge, 'AutomergeCore');

	let importMap = rootDoc && rootDoc.meta && rootDoc.meta.importMap ? rootDoc.meta.importMap : {imports:{}};
	importMap.imports["@automerge/automerge"] = "data:application/javascript;charset=utf-8," + encodeURIComponent(automergeCoreExports);
	importMap.imports["@automerge/automerge-repo"] = "data:application/javascript;charset=utf-8," + encodeURIComponent(automergeRepoExports);
	importMap = JSON.stringify(importMap);

	let caching = rootDoc && rootDoc.meta && rootDoc.meta.caching ? rootDoc.meta.caching : false;
	if (caching) {
		stratesWithCache.set(event.resultingClientId, rootDocHandle.documentId);
	}

	if (params.has('raw') || params.has('dl') || params.has('copy')) {
		if (!rootDoc) return new Response("No such strate", {status: 404, statusText: 'No such strate'});
		await sharing.caughtUp(rootDocHandle);
		rootDoc = rootDocHandle.doc();
		await sharing.rootDoc(rootDoc);
		let content;
		try {
			content = await strateContent(rootDocHandle, rootDoc, tagOrVersion, sharing);
			await sharing.contentDoc(content.doc);
		} catch (error) {
			return new Response(error.message, {status: 404, statusText: 'No such version'});
		}
		if (params.has('raw')) {
			let dom = jsonmlTools.toXML(content.doc.dom ?? coreVersions.EMPTY_DOM, SELF_CLOSING_TAGS);
			return new Response(`<!DOCTYPE html>\n${dom}`, {status: 200, statusText: 'OK', headers: {'Content-Type': 'text/html'}});
		}
		if (params.has('dl')) {
			const zip = await strateZip.toBlob(await repo, rootDoc, content.doc);
			const fileName = `${documentId}${tagOrVersion === undefined ? '' : '-' + tagOrVersion}.zip`;
			return new Response(zip, {status: 200, statusText: 'OK', headers: {
				'Content-Type': 'application/zip',
				'Content-Disposition': `attachment; filename="${fileName}"`
			}});
		}
		// ?copy: a new strate from this one (or the version), opened in its place (as upstream). It
		// syncs with the same servers, unless ?copy&local: then it stays on this device.
		const local = params.has('local');
		const copy = await coreVersions.copy(await repo, rootDocHandle, content.handle, { version: tagOrVersion, local });
		await (await repo).flush();
		return Response.redirect(`${BASE}s/${copy.documentId}${syncServer && !local ? '@' + syncServer : ''}/`);
	}

	return new Response(`<!DOCTYPE html>
	<html>
	<head>
		<script type="importmap">${importMap}</script>
		<script type="module" crossorigin src="${BASE}${DEV_SERVER ? 'index.js' : 'main.js'}"></script>
		

	</head>
	<body>
	</body>
	</html>`, {
		status: 200,
		statusText: 'OK',
		headers: {
			'Content-Type': 'text/html'
		}
	});
}

/**
 * A strate's content document and its content (at tagOrVersion, if given), with its servers'
 * latest changes.
 * @return {Promise<{handle: DocHandle, doc: object}>}
 */
async function strateContent(rootDocHandle, rootDoc, tagOrVersion, sharing) {
	const handle = rootDoc.content ? await (await repo).find(`automerge:${rootDoc.content}`) : rootDocHandle;
	await sharing.caughtUp(handle);
	if (tagOrVersion === undefined) return { handle, doc: await handle.doc() };
	const version = await coreVersions.resolve(await repo, rootDoc, handle, tagOrVersion);
	return { handle, doc: coreVersions.docAt(version) };
}

/**
 * This function takes a request stores the response data and headers in an automerge doc
 * @param request
 * @returns {Promise<(DocHandle<unknown>|Response)[]>}
 */
async function createDataDoc(request) {
	let clonedRequest = request.clone();
	let response;
	try {
		response = await fetch(clonedRequest);
	} catch (e) {
		console.warn(`Could not cache ${request.url}.`)
		return null;
	}
	try {
		if (response.type === 'opaque')	response = await fetch(clonedRequest.url);
	} catch (e) {
		console.warn(`Could not cache ${request.url}.`)
		return null;
	}
	let responseClone = response.clone()
	let headers = {};
	for (let [key, value] of responseClone.headers.entries()) {
		headers[key] = value;
	}
	let data = new Uint8Array(await responseClone.arrayBuffer());
	// We compute the checksum to see if we've seen this file before
	// The checksum -> docid pair is stored in indexeddb
	let checksum = md5(data);
	let knownAlready = await getDocId(checksum);
	let handle;
	if (knownAlready) {
		handle = await (await repo).find(knownAlready);
	} else {
		handle = await (await repo).create();
		await coreRepo.change(handle, d => {
			d.data = data;
			d.url = request.url;
			d.headers = headers;
			d.ts = Date.now();
		});
		await storeDocId(checksum, handle.documentId);
	}
	return handle;
}

function generateDOM(name, contentEditable=false) {
	const editable = contentEditable ? {'contentEditable': 'true'} : {}
	return ['html', {'__wid': coreUtils.randomString()}, '\n',
		[ 'head', {'__wid': coreUtils.randomString()}, '\n',
			[ 'title', {'__wid': coreUtils.randomString()}, name ], '\n'], '\n',
		[ 'body', {'__wid': coreUtils.randomString(), ...editable}, '\n' ]
	];
}


const openDatabase = () => {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open('docCache', 1);

		request.onupgradeneeded = function(event) {
			// Create an object store if it doesn't exist
			let db = event.target.result;
			if (!db.objectStoreNames.contains('hashToDocId')) {
				db.createObjectStore('hashToDocId', { keyPath: 'key' });
			}
		};

		request.onerror = function(event) {
			reject('IndexedDB database error: ', event.target.error);
		};

		request.onsuccess = function(event) {
			resolve(event.target.result);
		};
	});
};

const storeDocId = async (key, value) => {
	const db = await openDatabase();
	const transaction = db.transaction('hashToDocId', 'readwrite');
	const store = transaction.objectStore('hashToDocId');
	const request = store.put({ key: key, value: value });

	return new Promise((resolve, reject) => {
		request.onsuccess = function() {
			resolve('Data saved successfully');
		};
		request.onerror = function(event) {
			reject('Data save failed: ', event.target.error);
		};
	});
};

const getDocId = async (key) => {
	const db = await openDatabase();
	const transaction = db.transaction('hashToDocId', 'readonly');
	const store = transaction.objectStore('hashToDocId');
	const request = store.get(key);

	return new Promise((resolve, reject) => {
		request.onsuccess = function() {
			resolve(request.result ? request.result.value : null);
		};
		request.onerror = function(event) {
			reject('Data fetch failed: ', event.target.error);
		};
	});
};
} catch (ex){
    console.log("SW error", ex);

}
