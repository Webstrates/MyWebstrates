import {globalObject} from "./globalObject";
import {coreUtils} from "./coreUtils";
import { coreEvents } from './coreEvents.js';
import { coreRepo } from './coreRepo.js';

const coreFederationModule = {};

globalObject.createEvent('syncServerAdded');
globalObject.createEvent('syncServerRemoved');
// Per sync server, with its URI: 'connect' the first time it connects, 'disconnect' when the
// connection is lost (or the server removed), 'reconnect' when it is back. Unlike upstream's single
// server connection, being offline is normal here, and each server comes and goes on its own.
globalObject.createEvent('connect');
globalObject.createEvent('disconnect');
globalObject.createEvent('reconnect');
coreEvents.createEvent('syncServerStatus');

const everConnected = new Set();
const connectedNow = new Set();
function statusChanged(uri, status) {
	coreEvents.triggerEvent('syncServerStatus', uri, status);
	if (status === 'connected' && !connectedNow.has(uri)) {
		connectedNow.add(uri);
		const again = everConnected.has(uri);
		everConnected.add(uri);
		globalObject.triggerEvent(again ? 'reconnect' : 'connect', uri);
	} else if (status !== 'connected' && connectedNow.delete(uri)) {
		globalObject.triggerEvent('disconnect', uri);
	}
	if (status === 'closed') everConnected.delete(uri);
}

globalObject.publicObject.addSyncServer = (host) => {
	let uri;
	[host, uri] = cleanHost(host);
	coreRepo.change(automerge.rootHandle, (doc) => {
		if (!doc.meta.federations) doc.meta.federations = [];
		if (doc.meta.federations.includes(host)) return;
		doc.meta.federations.push(host);
	});
	tellServiceWorkerToFederate(uri);
}

globalObject.publicObject.removeSyncServer = (host) => {
	let uri;
	[host, uri] = cleanHost(host);
	coreRepo.change(automerge.rootHandle, (doc) => {
		if (!doc.meta.federations) return;
		if (!doc.meta.federations.includes(host)) return;
		doc.meta.federations = doc.meta.federations.filter(f => f !== host);
	})
	return coreFederationModule.removeSyncServerFromRepo(uri, automerge.repo);
}

globalObject.publicObject.getSyncServers = () => {
	return coreFederationModule.getSyncServers();
}

/**
 * The connection status of each sync server this page uses: {host: status}, where status is
 * 'connecting', 'connected' or 'disconnected'.
 */
globalObject.publicObject.getSyncServerStatus = () => {
	const statuses = {};
	for (const uri of coreFederationModule.getSyncServerUris()) {
		const status = syncServers.status(uri);
		statuses[uri.replace(/^wss?:\/\//, '')] = status === 'idle' ? 'connecting' : status;
	}
	return statuses;
}

function tellServiceWorkerToFederate(uri) {
	const messageChannel = new MessageChannel();
	navigator.serviceWorker.controller.postMessage({ type: "FEDERATE", host: uri }, [messageChannel.port2])
}

// One repo per page: created on first use.
let syncServers;
const syncServersFor = (repo) => (syncServers ??= coreRepo.createSyncServers(repo, { onStatus: statusChanged }));

coreFederationModule.addSyncServerToRepo = async function(uri, repo) {
	const servers = syncServersFor(repo);
	if (servers.has(uri)) {
		await servers.add(uri);
		return;
	}
	console.log("Connecting to sync server:", uri)
	await servers.add(uri);
	globalObject.triggerEvent('syncServerAdded', uri);
}

coreEvents.addEventListener('receivedDocument', async () => {
	let rootDoc = await automerge.rootHandle.doc();
	await Promise.all(rootDoc.meta.federations.map((host) => {
		let uri;
		[host, uri] = cleanHost(host);
		return coreFederationModule.addSyncServerToRepo(uri, automerge.repo);
	}));
	automerge.rootHandle.on('change', async (change) => {
		for (let p of change.patches) {
			if (p.action === 'splice' && p.path.join(".").startsWith('meta.federations')) {
				let host = p.value;
				let uri;
				[host, uri] = cleanHost(host);
				coreFederationModule.addSyncServerToRepo(uri, automerge.repo);
			}
			if (p.action === 'put' && p.path.join(".").startsWith('meta.federations')) {
				let rootDoc = await automerge.rootHandle.doc();
				let diff = coreFederationModule.getSyncServerUris().filter(x => !rootDoc.meta.federations.includes(x.replace(/(^\w+:|^)\/\//, '')));
				if (diff.length > 0) {
					for (let uri of diff) {
						globalObject.triggerEvent('syncServerRemoved', uri);
					}
				}
			}
		}
	});
});


coreFederationModule.getSyncServerUris = function() {
	return syncServers ? syncServers.list() : [];
}

coreFederationModule.getSyncServers = function() {
	return coreFederationModule.getSyncServerUris().map(s => s.replace(/^wss?:\/\//, ''));
}

coreFederationModule.removeSyncServerFromRepo = async function(uri, repo) {
	if (syncServersFor(repo).remove(uri)) {
		globalObject.triggerEvent('syncServerRemoved', uri);
	}
}

function cleanHost(host) {
	host = host.replace(/(^\w+:|^)\/\//, '');
	let uri = coreUtils.syncServerUri(host);
	if (coreUtils.isValidUrl(uri) === false) {
		throw new Error('Invalid host ' + host);
		return;
	}
	return [host, uri];
}

export const coreFederation = coreFederationModule;
