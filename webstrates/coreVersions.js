'use strict';

// Finding and copying versions of a strate. Used by pages (static mode, copy, restore) and by the
// service worker (/s/{id}/{tagOrVersion}/, ?copy, ?dl), so it takes the repo and documents as
// arguments rather than reading the page's globals.

import { coreRepo } from './coreRepo.js';

const coreVersionsModule = {};

/** What a strate shows at a version without a DOM (e.g. version 0, before it was created). */
coreVersionsModule.EMPTY_DOM = ['html', {}, ['head', {}], ['body', {}]];

/** Whether a tag or version is a version number (tags cannot begin with a digit). */
coreVersionsModule.isVersionNumber = (tagOrVersion) => typeof tagOrVersion === 'number'
	|| /^\d+$/.test(String(tagOrVersion));

/**
 * Finds the content document and heads that a version number, tag label or version hash names.
 * Version numbers count the changes of the current content document. A tag may point into an
 * archived content document (see archiveHistory()); it is looked up in the repo.
 * @param {Repo} repo
 * @param {object} rootDoc The strate's root document.
 * @param {DocHandle} contentHandle The current content document's handle.
 * @param {string|number} tagOrVersion
 * @return {Promise<{handle: DocHandle, heads: string[]}>}
 */
coreVersionsModule.resolve = async (repo, rootDoc, contentHandle, tagOrVersion) => {
	if (coreVersionsModule.isVersionNumber(tagOrVersion)) {
		const version = Number(tagOrVersion);
		const history = contentHandle.history();
		if (version >= history.length || version < 0) {
			throw new Error(`Invalid version number: ${tagOrVersion}`);
		}
		return { handle: contentHandle, heads: history[version] };
	}
	const tag = rootDoc?.meta?.tags?.[tagOrVersion];
	if (tag) {
		const handle = tag.contentDocId === contentHandle.documentId
			? contentHandle
			: await repo.find(`automerge:${tag.contentDocId}`);
		return { handle, heads: [tag.versionHash] };
	}
	// Otherwise a version hash.
	return { handle: contentHandle, heads: [String(tagOrVersion)] };
};

/**
 * The document at a version found by resolve().
 * @return {object}
 */
coreVersionsModule.docAt = ({ handle, heads }) => {
	let doc;
	try {
		doc = handle.view(heads).doc();
	} catch (error) {
		throw new Error(`${heads.join(',')} is not a version of this strate.`);
	}
	if (!doc) throw new Error(`${heads.join(',')} is not a version of this strate.`);
	return doc;
};

/**
 * The number of a version (its index in the history of its content document), if it has one.
 * @return {number|undefined}
 */
coreVersionsModule.versionNumber = ({ handle, heads }) => {
	const key = [...heads].sort().join(',');
	const index = handle.history().findIndex((candidate) => [...candidate].sort().join(',') === key);
	return index === -1 ? undefined : index;
};

/**
 * Copies a strate, or one of its versions, into a new strate (without its tags).
 * @param {Repo} repo
 * @param {DocHandle} rootHandle
 * @param {DocHandle} contentHandle The current content document's handle (the root handle for a
 *   legacy strate without a separate content document).
 * @param {object} [options]
 * @param {string|number} [options.version] Version number, tag or version hash to copy.
 * @param {boolean} [options.local] If true, the copy has no sync servers.
 * @return {Promise<DocHandle>} The new strate's root handle.
 */
coreVersionsModule.copy = async (repo, rootHandle, contentHandle, { version, local = false } = {}) => {
	const rootDoc = await rootHandle.doc();
	let sourceDoc = await contentHandle.doc();
	if (version !== undefined) {
		sourceDoc = coreVersionsModule.docAt(await coreVersionsModule.resolve(repo, rootDoc, contentHandle, version));
	}
	if (rootDoc.content) {
		const newRootHandle = await repo.create();
		const newContentHandle = await repo.create(structuredClone(sourceDoc));
		await coreRepo.change(newRootHandle, doc => {
			doc.content = newContentHandle.documentId;
			const meta = JSON.parse(JSON.stringify(rootDoc.meta));
			meta.tags = {}; // Remove old tagged versions
			if (local) meta.federations = [];
			doc.meta = meta;
		});
		return newRootHandle;
	}
	const newContentHandle = await repo.create();
	await coreRepo.change(newContentHandle, doc => {
		// Copy over all properties from the source doc
		for (const key in sourceDoc) {
			doc[key] = structuredClone(sourceDoc[key]);
		}
		if (!doc.meta) doc.meta = {};
		if (local) doc.meta.federations = [];
		doc.meta.tags = {};
	});
	return newContentHandle;
};

export const coreVersions = coreVersionsModule;
