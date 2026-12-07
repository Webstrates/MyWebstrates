import { globalObject } from './globalObject.js';
import {coreRepo} from './coreRepo.js';
import {coreUtils} from './coreUtils.js';

const versioningModule = {};

/**
 * Get the current version number of the strate.
 */
Object.defineProperty(globalObject.publicObject, 'version', {
	get: () => {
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
	return automerge.contentHandle.heads()[0];
}

/**
 * Get the list of patches from the current version to the previous given version.
 * @param handle
 * @param version
 * @returns {Promise<Patch[]>}
 */
versioningModule.diffFromNewToOld = async (handle, version) => {
	let allChanges = handle.history();
	let oldHeads;
	if (typeof version === 'number') {
		const versionIndex = version;
		if (version >= allChanges.length || version < 0) {
			throw new Error("Invalid version number");
		}
		oldHeads = allChanges[versionIndex];
		if (oldHeads.length > 1) {
			throw new Error("Old version has multiple heads and represents a conflict. Cannot create a diff.");
		}
	} else if (typeof version === 'string') {
		version = await convertTagOrNumberToVersionHash(version);
		oldHeads = [version];
	}
	try {
		return automerge.contentHandle.diff(oldHeads);
	} catch (e) {
		throw new Error(`${version} is not a proper version hash, number or tag.`);
	}
}

async function convertTagOrNumberToVersionHash(version) {
	if (typeof version === 'number') {
		const allChanges = automerge.contentHandle.history();
		if (version >= allChanges.length || version < 0) {
			throw new Error("Invalid version number");
		}
		let heads = allChanges[version];
		if (heads.length > 1) {
			throw new Error("Old version has multiple heads and represents a conflict.");
		}
		return heads[0];
	}
	let rootDoc = await automerge.rootHandle.doc();
	if (!rootDoc.meta.tags) return version;
	if (!rootDoc.meta.tags[version]) return version;
	let contentDocId = rootDoc.content;
	let tag = rootDoc.meta.tags[version];
	if (tag.contentDocId !== contentDocId) {
		throw new Error("Accessing tags in archived strates is not yet supported");
		return;
	}
	return rootDoc.meta.tags[version].versionHash;
}

versioningModule.restore = async (handle, version) => {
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



Object.defineProperty(globalObject.publicObject, 'tag', {
	value: async (tag) => {
		await coreRepo.change(automerge.rootHandle, doc => {
			if (!doc.meta.tags) doc.meta.tags = {};
			doc.meta.tags[tag] = {
				contentDocId: automerge.contentHandle.documentId,
				versionHash: versioningModule.currentVersionHash()
			};
		});
	}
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
	let sourceDoc = await automerge.contentHandle.doc();
	let rootDoc = await automerge.rootHandle.doc();

	if (options.version !== undefined) {
		const version = await convertTagOrNumberToVersionHash(options.version);
		// view() returns a handle on the old version, not the document itself.
		sourceDoc = automerge.contentHandle.view([version]).doc();
	} else {
		sourceDoc = await automerge.contentHandle.doc();
	}
	if (rootDoc.content) {
		let newRootHandle = await automerge.repo.create();
		let newContentHandle = await automerge.repo.create(structuredClone(sourceDoc));
		await coreRepo.change(newRootHandle, doc => {
			doc.content = newContentHandle.documentId;
			let meta = JSON.parse(JSON.stringify(rootDoc.meta));
			meta.tags = {}; // Remove old tagged versions
			if (options.local) {
				meta.federations = [];
			}
			doc.meta = meta;
		});
		return newRootHandle;
	} else {
		let newContentHandle = await automerge.repo.create();
		await coreRepo.change(newContentHandle, doc => {
			// Copy over all properties from the source doc
			for (const key in sourceDoc) {
				doc[key] = structuredClone(sourceDoc[key]);
			}
			if (options.local) {
				doc.meta.federations = [];
			}
			doc.meta.tags = {};
		});
		return newContentHandle;
	}

}

/**
 * Copy the current strate.
 * options.local: If true, the new strate will not be federated.
 * options.version: The version to copy from. If undefined, the current version is copied.
 * The version can either be a number or a version hash.
 */
Object.defineProperty(globalObject.publicObject, 'copy', {
		value: async (options = {local: false, version: undefined, openInNewTab: true}) => {
			let newDocHandle = await versioningModule.copy(options);
			if (options.openInNewTab) {
				await new Promise(r => setTimeout(r, 500));
				window.open(coreUtils.appPath(`s/${newDocHandle.documentId}/`), '_blank');
			}
			return newDocHandle;
		}
});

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
