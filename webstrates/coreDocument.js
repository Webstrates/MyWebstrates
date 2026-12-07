'use strict';
import {coreEvents} from './coreEvents.js';
import {coreOpCreator} from './coreOpCreator.js';
import {corePathTree} from './corePathTree.js';
import { coreUtils } from "./coreUtils";
import {coreRepo} from './coreRepo.js';
import {coreMutation} from './coreMutation.js';

const coreDocumentModule = {};

let document;

coreDocumentModule.setDocument = (_document) => {
	document = _document;
}

coreEvents.createEvent('receivedOps');
coreEvents.createEvent('assetAdded');
coreEvents.createEvent('assetDeleted');
coreEvents.createEvent('dataUpdated');
coreEvents.createEvent('dataUpdatedWithPatchSet');

coreDocumentModule.localDataUpdates = false;

coreDocumentModule.subscribeToOps = function() {
	// Each delivery of mutation records is saved as one change: every change is a separately
	// signed, stored and synced commit in automerge-repo 3, so e.g. 200 edits made in one go would
	// otherwise cost ~2 ms each. The ops join the delivery's change as they are created
	// (coreRepo.change), so creating the next op sees the earlier ones (coreOpCreator reads the
	// change's draft). Ops outside a delivery (e.g. throttled ones) are saved on their own.
	let batchContext = null;
	coreMutation.setDeliveryWrapper((handleDelivery) => {
		if (!automerge.contentHandle) return handleDelivery();
		batchContext = { ops: [] };
		let delivered = false;
		try {
			saveChange(() => {
				delivered = true;
				handleDelivery();
			}, batchContext);
		} finally {
			batchContext = null;
			// The delivery must always be handled, or the PathTree falls out of step with the DOM. If
			// the change failed before running (e.g. the document refuses edits), handle it unbatched:
			// each op then tries to save, and reports its failure, on its own.
			if (!delivered) handleDelivery();
		}
	});
	coreEvents.addEventListener('createdOps', (ops) => {
		if (batchContext) batchContext.ops.push(...ops);
		saveChange((doc) => applyOpsToDoc(ops, doc), { ops });
	}, coreEvents.PRIORITY.IMMEDIATE);
}

/**
 * Changes the content document without applying the resulting patches to the DOM again (they come
 * from the DOM). The handle emits 'change' synchronously inside change(), which is what
 * suppressChanges relies on; also true for automerge-repo 3 (spike/test/repoBasics.test.js).
 */
function saveChange(changeFn, context) {
	const outermost = !window.suppressChanges;
	window.suppressChanges = true;
	try {
		coreRepo.change(automerge.contentHandle, changeFn, context);
	} finally {
		if (outermost) window.suppressChanges = false;
	}
}

coreDocumentModule.handlePatches = function(patches, doc) {
	coreOpCreator.suppressAddingWids = true;
	try {
		processPatches(patches, doc);
	} finally {
		coreOpCreator.suppressAddingWids = false;
	}
}


/**
 * Called as a result of an incoming sync message.
 * @param patches
 * @param doc The content document after the patches.
 */
function processPatches(patches, doc) {
	patches = coreUtils.consolidateAutomergePatches(patches);
	let assetPatch;
	let hasDataPatch = false;
	for (let patch of patches) {
		if (patch.path[0] === 'data') hasDataPatch = true;
	}
	if (hasDataPatch) {
		let dataPatches = structuredClone(patches).filter(patch => patch.path[0] === 'data').map(patch => {
			patch.path.shift();
			return patch;
		});
		coreEvents.triggerEvent('dataUpdatedWithPatchSet', {local: coreDocumentModule.localDataUpdates, patches: dataPatches})
	}
	for (let patch of patches) {
		let path = patch.path;
		let first = path.shift();
		switch (first) {
			case 'dom':
				let patchOps = generateOpsFromPatch(patch, doc);
				if (patchOps) coreEvents.triggerEvent('receivedOps', patchOps);
			case 'meta':
				break;
			case 'assets':
				if (patch.action === 'del') {
					handleUpdateToAssets(patch);
					break;
				} else if (patch.action === 'insert') { //We have to consolidate the subsequent puts into one patch
					assetPatch = structuredClone(patch);
				} else if (assetPatch && patch.action == 'put' && assetPatch.path[0] === patch.path[0]) {
					assetPatch.values[0][patch.path[1]] = patch.value;
				}
				if (assetPatch && assetPatch.values[0].fileName && assetPatch.values[0].fileSize && assetPatch.values[0].mimeType && assetPatch.values[0].id) {
					handleUpdateToAssets(assetPatch);
					assetPatch = undefined;
				}
				break;
			case 'data':
				coreEvents.triggerEvent('dataUpdated', {local: coreDocumentModule.localDataUpdates, patch: patch});
				break;
		}
	}
}

/**
 * Triggers events if assets are modified
 * @param patch
 */
function handleUpdateToAssets(patch) {
	if (patch.path.length !== 1) return; // We don't care about attributes being changed. They shouldn't!
	if (patch.action === 'insert') { // Adding an asset
		coreEvents.triggerEvent('assetAdded', patch.values[0]);
	} else if (patch.action === 'del') { // Removing an asset
		coreEvents.triggerEvent('assetDeleted', patch.path[0]);
	}
}

let noTag; // Automerge will insert a new element with no tagname and then update the tagname. We can't handle this, so we do it in two steps.

/**
 * Internally Webstrates used Json0 ops for representing any changes to documents.
 * This function creates Json0 ops from Automerge patches.
 * @param patch
 * @returns {*[]} Array of ops.
 */
function generateOpsFromPatch(patch, doc) {
	// Browsers only write strings as attribute values, but other peers may write objects or lists.
	// A patch inside such a value sets the whole attribute again (shown as JSON).
	const attributeIndex = patch.path.findIndex((key) => typeof key === 'string');
	if (doc && attributeIndex !== -1 && attributeIndex < patch.path.length - 1) {
		const attributePath = patch.path.slice(0, attributeIndex + 1);
		const value = attributePath.reduce((node, key) => node?.[key], doc.dom);
		if (typeof value !== 'string') return [{p: attributePath, oi: value}];
	}
	return coreUtils.generateOpsFromAutomergePatch(patch);
}

function applyOpsToDoc(ops, doc) {
	for (let op of ops) {
		applyOptoAMDoc(op, doc);
	}
}

function setAttribute(root, path, attributeName, value) {
	if (path.length > 0) {
		setAttribute(root[path.shift()], path, attributeName, value);
	} else {
		root[attributeName] = value;
	}
}

function removeAttribute(root, path, attributeName) {
	if (path.length > 0) {
		removeAttribute(root[path.shift()], path, attributeName);
	} else {
		delete root[attributeName];
	}
}

function deleteInText(root, path, charIndex, str) {
	let length = Number(str.length);
	Automerge.splice(root, path, charIndex, length);
}

function insertInText(root, path, charIndex, str) {
	Automerge.splice(root, path, charIndex, 0, str);
}

function deleteNode(root, path) {
	if (path.length > 1) {
		deleteNode(root[path.shift()], path);
	} else {
		root.splice(path[0], 1);
	}
}

function insertNode(root, path, node) {
	if (path.length > 1) {
		insertNode(root[path.shift()], path, node);
	} else {
		root.splice(path[0], 0, JSON.parse(JSON.stringify(node)));
	}
}

function applyOptoAMDoc(op, doc) {
	let charIndex, attributeName;
	const path = structuredClone(op.p);
	if (path.length === 0) {
		return;
	}

	// We have to use "prop in obj" syntax, because not all properties have a value, necessarily
	// (i.e. `oi`).
	if ('si' in op || 'sd' in op) {
		// For string insertions and string deletions, we extract the character index from the path.
		charIndex = path.pop();
	}

	if ('oi' in op || 'od' in op) {
		// For attribute insertions and attribute deletions, we extract the attribtue name from the
		// path.
		attributeName = path.pop();
	}
	// Attribute insertion (object insertion). Also catches replace operations, i.e. operations with
	// both `oi` and `od`.
	if ('oi' in op) {
		return setAttribute(doc.dom, path, attributeName, op.oi);
	}

	// Attribute removal (object deletion)
	if ('od' in op) {
		return removeAttribute(doc.dom, path, attributeName);
	}

	// String deletion.
	if ('sd' in op) {
		return deleteInText(doc.dom, path, charIndex, op.sd);
	}

	// String insertion.
	if ('si' in op) {
		return insertInText(doc.dom, path, charIndex, op.si);
	}

	// Node replacement, either a regular node, tag renaming, or a complete replacement of
	// attributes.
	if ('li' in op && 'ld' in op) {
		console.log("Pretty sure this doesn't happen");
		//return replaceNode(doc.dom, path, op.li);
	}

	// Element deletion operation (list deletion).
	if ('ld' in op) {
		return deleteNode(doc.dom, path);
	}

	// Element insertion operation (list insertion).
	if ('li' in op) {
		return insertNode(doc.dom, path, op.li);
	}
}

export const coreDocument = coreDocumentModule;
