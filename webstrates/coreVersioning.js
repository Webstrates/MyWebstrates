import { globalObject } from './globalObject.js';
import {coreEvents} from './coreEvents.js';
import {coreRepo} from './coreRepo.js';
import {coreUtils} from './coreUtils.js';
import {coreVersions} from './coreVersions.js';

const versioningModule = {};

coreEvents.createEvent('receivedTags');
globalObject.createEvent('tag');
globalObject.createEvent('untag');

/**
 * In static mode (/s/{id}/{tagOrVersion}/), the version shown: {handle, heads} (set by index.js).
 */
versioningModule.staticVersion = undefined;

/**
 * Get the current version number of the strate (in static mode, the one shown).
 */
Object.defineProperty(globalObject.publicObject, 'version', {
	get: () => {
		if (versioningModule.staticVersion) return coreVersions.versionNumber(versioningModule.staticVersion);
		return automerge.contentHandle.history().length-1;
	}
});

/**
 * Get tags.
 */
Object.defineProperty(globalObject.publicObject, 'tags', {
	get: () => {
		return structuredClone(automerge.rootDoc.meta.tags);
	}
});

/**
 * Get the version hash of the current version.
 */
Object.defineProperty(globalObject.publicObject, 'versionHash', {
	get: () => versioningModule.currentVersionHash(),
});

versioningModule.currentVersionHash = () => {
	if (versioningModule.staticVersion) return versioningModule.staticVersion.heads[0];
	return automerge.contentHandle.heads()[0];
}

/** Finds the content document and heads of a version number, tag or version hash. */
const resolve = async (tagOrVersion) => coreVersions.resolve(automerge.repo, await automerge.rootHandle.doc(),
	automerge.contentHandle, tagOrVersion);

/**
 * Get the list of patches from the current version to the previous given version.
 * @param handle
 * @param version
 * @returns {Promise<Patch[]>}
 */
versioningModule.diffFromNewToOld = async (handle, version) => {
	const { heads } = await resolve(version);
	try {
		return handle.diff(heads);
	} catch (e) {
		throw new Error(`${version} is not a proper version hash, number or tag.`);
	}
}

async function convertTagOrNumberToVersionHash(version) {
	const { heads } = await resolve(version);
	if (heads.length > 1) {
		throw new Error("Old version has multiple heads and represents a conflict.");
	}
	return heads[0];
}

versioningModule.restore = async (handle, version) => {
	const target = await resolve(version);
	if (target.handle.documentId !== handle.documentId) {
		// A tag in an archived content document: no diff across documents, so its content replaces
		// the current one.
		const source = coreVersions.docAt(target);
		await coreRepo.change(handle, (doc) => replaceDocument(doc, source));
		return;
	}
	const diffFromNewToOld = await versioningModule.diffFromNewToOld(handle, version);
	// Version 0 is the empty document from before the strate was created. Restoring to it (or any
	// other version without a DOM) empties the strate, but keeps the html, head and body elements.
	const restoresDOM = !diffFromNewToOld.some((patch) => patch.action === 'del' && patch.path.length === 1
		&& patch.path[0] === 'dom');
	await coreRepo.change(handle, (doc) => {
		if (restoresDOM) {
			AutomergeCore.applyPatches(doc, diffFromNewToOld);
		} else {
			emptyDocument(doc);
		}
	});
}

/**
 * Replaces the content of a document with that of another (in a change). The html, head and
 * body elements are kept, so the pages showing it keep theirs.
 * @param doc Content document (in a change).
 * @param source Content document to copy from.
 */
versioningModule.replaceDocument = replaceDocument;
function replaceDocument(doc, source) {
	emptyDocument(doc);
	const copyAttributes = (element, sourceElement) => {
		for (const [name, value] of Object.entries(sourceElement[1] || {})) {
			if (name !== '__wid') element[1][name] = structuredClone(value);
		}
	};
	const sourceHtml = Array.isArray(source.dom) ? source.dom : coreVersions.EMPTY_DOM;
	const html = doc.dom;
	copyAttributes(html, sourceHtml);
	const isElement = (node, tagName) => Array.isArray(node) && String(node[0]).toLowerCase() === tagName;
	let position = 2;
	for (const child of sourceHtml.slice(2)) {
		const tagName = ['head', 'body'].find((name) => isElement(child, name));
		const index = tagName ? html.findIndex((node, i) => i >= position && isElement(node, tagName)) : -1;
		if (index === -1) {
			html.splice(position, 0, structuredClone(child));
			position++;
			continue;
		}
		copyAttributes(html[index], child);
		html[index].push(...structuredClone(child.slice(2)));
		position = index + 1;
	}
	if (source.assets) {
		if (!doc.assets) doc.assets = [];
		doc.assets.push(...structuredClone(source.assets));
	}
	if (source.data) {
		if (!doc.data) doc.data = {};
		Object.assign(doc.data, structuredClone(source.data));
	}
}

/**
 * Removes all content from a document, except the html, head and body elements (and their wids).
 * @param doc Content document (in a change).
 */
function emptyDocument(doc) {
	const emptyElement = (element) => {
		for (const name of Object.keys(element[1] || {})) {
			if (name !== '__wid') delete element[1][name];
		}
	};
	const html = doc.dom;
	emptyElement(html);
	for (let i = html.length - 1; i >= 2; i--) {
		const child = html[i];
		if (Array.isArray(child) && ['head', 'body'].includes(String(child[0]).toLowerCase())) {
			emptyElement(child);
			child.splice(2);
		} else {
			html.splice(i, 1);
		}
	}
	doc.assets?.splice(0);
	for (const key of Object.keys(doc.data || {})) delete doc.data[key];
}



/**
 * Tags a version (by default the current one) with a label. Without arguments, returns the label
 * of the current version, if it has one (as upstream).
 */
Object.defineProperty(globalObject.publicObject, 'tag', {
	value: (label, version) => {
		if (label === undefined && version === undefined) {
			const hash = versioningModule.currentVersionHash();
			const tags = automerge.rootDoc.meta?.tags || {};
			return Object.keys(tags).find((candidate) => tags[candidate].versionHash === hash);
		}
		// Labels name versions in URLs (/s/{id}/{label}/), next to version numbers and asset names.
		if (/^\d/.test(label)) throw new Error('Tag name should not begin with a number');
		if (String(label).includes('.')) throw new Error('Tag name should not contain periods');
		return (async () => {
			const target = version === undefined
				? { handle: automerge.contentHandle, heads: [versioningModule.currentVersionHash()] }
				: await resolve(version);
			await coreRepo.change(automerge.rootHandle, doc => {
				if (!doc.meta.tags) doc.meta.tags = {};
				doc.meta.tags[label] = {
					contentDocId: target.handle.documentId,
					versionHash: target.heads[0]
				};
			});
		})();
	}
});

// The tag and untag events: (version, label, versionHash). version is undefined for a tag in an
// archived content document.
coreEvents.addEventListener('receivedDocument', () => {
	let tags = structuredClone(automerge.rootDoc.meta?.tags || {});
	coreEvents.triggerEvent('receivedTags', structuredClone(tags));
	const versionOf = (tag) => tag.contentDocId === automerge.contentHandle.documentId
		? coreVersions.versionNumber({ handle: automerge.contentHandle, heads: [tag.versionHash] })
		: undefined;
	automerge.rootHandle.on('change', ({ doc }) => {
		const newTags = doc.meta?.tags || {};
		const same = (a, b) => a && b && a.contentDocId === b.contentDocId && a.versionHash === b.versionHash;
		for (const [label, tag] of Object.entries(tags)) {
			if (!same(tag, newTags[label])) globalObject.triggerEvent('untag', versionOf(tag), label, tag.versionHash);
		}
		for (const [label, tag] of Object.entries(newTags)) {
			if (!same(tags[label], tag)) globalObject.triggerEvent('tag', versionOf(tag), label, tag.versionHash);
		}
		tags = structuredClone(newTags);
	});
});

/**
 * Removes a tag, given its label, or all tags of a version, given its number (as upstream).
 */
Object.defineProperty(globalObject.publicObject, 'untag', {
	value: async (tagOrVersion) => {
		let versionHash;
		if (typeof tagOrVersion === 'number') {
			versionHash = await convertTagOrNumberToVersionHash(tagOrVersion);
		}
		await coreRepo.change(automerge.rootHandle, doc => {
			const tags = doc.meta.tags;
			if (!tags) return;
			for (const label of Object.keys(tags)) {
				if (versionHash === undefined ? label === tagOrVersion : tags[label].versionHash === versionHash) {
					delete tags[label];
				}
			}
		});
	}
});

/**
 * Makes a new flat copy of the content document and stores a reference to the old one.
 */
Object.defineProperty(globalObject.publicObject, 'archiveHistory', {
	get: () => archiveHistory,
	set: () => { throw new Error('Internal archiveHistory method should not be modified'); },
	enumerable: false
});

async function archiveHistory() {
	let userConfirmed = confirm("You are about to archive the history of this strate. This is an experimental feature, are you sure you want to continue?\nThe page will reload five seconds after archiving.");
	if (!userConfirmed) {
		console.log("Archiving aborted");
		return;
	}
	let newContentHandle = await automerge.repo.create();
	let currentContentDoc = await automerge.contentHandle.doc();
	await coreRepo.change(newContentHandle, doc => {
		// Copy over all properties from the source doc
		for (const key in currentContentDoc) {
			doc[key] = structuredClone(currentContentDoc[key]);
		}
	});
	let rootDocHeads = automerge.rootHandle.heads();
	let contentDocHeads = newContentHandle.heads();
	await coreRepo.change(automerge.rootHandle, doc => {
		if (!doc.meta.archive) doc.meta.archive = [];
		doc.meta.archive.push({
			contentDoc: automerge.contentHandle.documentId,
			contentDocHeads: contentDocHeads,
			rootDocHeads: rootDocHeads,
			timestamp: Date.now(),
		});
		doc.content = newContentHandle.documentId;
	});
	console.log("Reloading page in 5 seconds");
	setTimeout(() => {
		location.reload();
	}, 5000);
}

/**
 * Restore the strate to a previous version.
 */
Object.defineProperty(globalObject.publicObject, 'restore', {
	value: async (version) => {
		await versioningModule.restore(automerge.contentHandle, version);
	}
});

/**
 * Copy the current strate.
 * @param handle
 * @param repo
 * @param options
 * @returns {Promise<*>}
 */
versioningModule.copy = async (options = {local: false, version: undefined}) => {
	return coreVersions.copy(automerge.repo, automerge.rootHandle, automerge.contentHandle, options);
}

/**
 * Copy the current strate.
 * options.local: If true, the copy stays on this device: it has no sync servers, neither this
 * strate's federations nor the server in this page's URL.
 * options.version: The version to copy from. If undefined, the current version is copied.
 * The version can either be a number or a version hash.
 * options.openInNewTab: Open the copy in a new tab (at the same server, unless local).
 */
Object.defineProperty(globalObject.publicObject, 'copy', {
		value: async (options = {local: false, version: undefined, openInNewTab: true}) => {
			let newDocHandle = await versioningModule.copy(options);
			if (options.openInNewTab) {
				await new Promise(r => setTimeout(r, 500));
				window.open(coreUtils.appPath(`s/${versioningModule.copyPath(newDocHandle.documentId, options)}/`), '_blank');
			}
			return newDocHandle;
		}
});

/** The path of a copy below s/: at the same sync server as this page, unless options.local. */
versioningModule.copyPath = (documentId, options = {}) => {
	const remoteHost = coreUtils.getLocationObject()?.remoteHost;
	return remoteHost && !options.local ? `${documentId}@${remoteHost}` : documentId;
};

/**
 * Clone the current strate.
 * @param handle
 * @param repo
 * @returns {Promise<*>}
 */
versioningModule.clone = async () => {
	const rootDoc = await automerge.rootHandle.doc()
	let clonedContentHandle = await automerge.repo.clone(automerge.contentHandle);
	if (!rootDoc.content) {
		return clonedContentHandle;
	}
	let rootHandle = await automerge.repo.create();
	await coreRepo.change(rootHandle, doc => {
		doc.content = clonedContentHandle.documentId;
		doc.meta = JSON.parse(JSON.stringify(rootDoc.meta));
	});
	return rootHandle;
}

/**
 * Clone the current strate.
 * Opens the cloned strate in a new tab
 */
Object.defineProperty(globalObject.publicObject, 'clone', {
	value: async (options = {openInNewTab: true}) => {
		let clonedDocHandle = await versioningModule.clone();
		if (options.openInNewTab) {
			await new Promise(r => setTimeout(r, 500));
			window.open(coreUtils.appPath(`s/${clonedDocHandle.documentId}/`), '_blank');
		}
		return clonedDocHandle;
	}
});

/**
 * Merge the changes from another strate into the current strate.
 * @param {string} otherStrateId The id of the strate to merge changes from.
 */
Object.defineProperty(globalObject.publicObject, 'merge', {
	value: async (otherStrateId) => {
		const rootDoc = await automerge.rootHandle.doc();
		let otherStrateHandle = await automerge.repo.find(`automerge:${otherStrateId}`);
		let otherStrateDoc = await otherStrateHandle.doc();
		if (rootDoc.content) {
			let otherStrateContentDocId = otherStrateDoc.content;
			let otherStrateContentHandle = await automerge.repo.find(`automerge:${otherStrateContentDocId}`);
			automerge.contentHandle.merge(otherStrateContentHandle);
		} else {
			automerge.rootHandle.merge(otherStrateHandle);
		}
	}
});

export const versioning = versioningModule;
