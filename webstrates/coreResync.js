'use strict';

// Brings the DOM back in line with the content document after a DOM write failed (report.md §3.4).
// A failed write leaves the DOM with an edit the document does not have, so the PathTree and the
// paths of every later op no longer match the document. The document is what every other page
// shows, so the DOM follows it: matching nodes are kept (elements by tag name and wid), so their
// state, listeners and scripts survive, and only what differs is inserted, removed or changed.
// Transient nodes are left as they are. The unsaved edit is lost; it was reported as editingError.

import { coreEvents } from './coreEvents.js';
import { coreJsonML } from './coreJsonML.js';
import { coreMutation } from './coreMutation.js';
import { corePathTree } from './corePathTree.js';
import { coreUtils } from './coreUtils.js';
import './databaseErrors.js'; // Creates the databaseError event.

const coreResyncModule = {};

let document;
coreResyncModule.setDocument = (_document) => {
	document = _document;
};

coreEvents.createEvent('resynced');

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** What a JsonML child is: an element, a comment or text (anything else is shown as text). */
function kindOf(jml) {
	if (!Array.isArray(jml)) return 'text';
	return jml[0] === '!' || jml[0] === '#comment' ? 'comment' : 'element';
}

const commentText = (jml) => jml.slice(typeof jml[1] === 'string' ? 1 : 2).join('');

/** Whether a DOM node and a JsonML child are the same node (its content may still differ). */
function matches(node, jml) {
	switch (kindOf(jml)) {
		case 'text':
			return node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE;
		case 'comment':
			return node.nodeType === Node.COMMENT_NODE;
		default: {
			if (node.nodeType !== Node.ELEMENT_NODE
				|| node.tagName.toLowerCase() !== String(jml[0]).toLowerCase()) return false;
			const wid = isPlainObject(jml[1]) ? jml[1].__wid : undefined;
			return !wid || !node.__wid || node.__wid === wid;
		}
	}
}

/** The namespace new children of an element are created in (as coreOpApplier does). */
function namespaceOf(element) {
	if (!element || !element.closest) return undefined;
	if (element.closest('foreignObject') && !(element instanceof SVGForeignObjectElement)) {
		return document.body.namespaceURI;
	}
	return element.getAttribute('xmlns') || element.namespaceURI;
}

function create(jml, parentElement) {
	switch (kindOf(jml)) {
		case 'text':
			return document.createTextNode(coreUtils.toText(jml));
		case 'comment':
			return document.createComment(commentText(jml));
		default:
			return coreJsonML.toHTML(jml, namespaceOf(parentElement));
	}
}

function update(node, jml) {
	switch (kindOf(jml)) {
		case 'text': {
			const text = coreUtils.toText(jml);
			if (node.data !== text) node.data = text;
			break;
		}
		case 'comment': {
			const text = commentText(jml);
			if (node.data !== text) node.data = text;
			break;
		}
		default:
			updateElement(node, jml);
	}
}

function updateElement(element, jml) {
	const hasAttributes = isPlainObject(jml[1]);
	const attributes = hasAttributes ? jml[1] : {};

	// Attributes as coreJsonML.toHTML sets them.
	const wanted = new Map();
	for (const key of Object.keys(attributes)) {
		if (key.toLowerCase() === '__wid') continue;
		wanted.set(coreUtils.unescapeDots(coreUtils.sanitizeString(key)), coreUtils.unescape(attributes[key]) || '');
	}
	for (const [name, value] of wanted) {
		if (element.getAttribute(name) === value) continue;
		try {
			element.setAttribute(name, value);
		} catch (error) {
			// A name the DOM does not accept; toHTML could not set it either.
		}
	}
	for (const { name } of Array.from(element.attributes)) {
		if (!wanted.has(name) && !config.isTransientAttribute(element, name)) element.removeAttribute(name);
	}
	if (attributes.__wid && element.__wid !== attributes.__wid) {
		coreUtils.setWidOnElement(element, attributes.__wid);
	}

	// Iframe children are never part of the document.
	if (['IFRAME', 'FRAME'].includes(element.tagName.toUpperCase())) return;
	const container = element.content && element.content.nodeType === Node.DOCUMENT_FRAGMENT_NODE
		? element.content : element;
	updateChildren(container, element, jml.slice(hasAttributes ? 2 : 1));
}

function updateChildren(container, element, jmlChildren) {
	// Only nodes that belong in the document are compared; transient ones stay where they are.
	const current = Array.from(container.childNodes).filter(corePathTree.isPersisted);
	jmlChildren.forEach((jml, index) => {
		const node = current[index];
		if (node && matches(node, jml)) {
			update(node, jml);
			return;
		}
		// An element further on with the same wid has moved here.
		const wid = kindOf(jml) === 'element' && isPlainObject(jml[1]) ? jml[1].__wid : undefined;
		const moved = wid && current.slice(index + 1).find((candidate) => candidate.__wid === wid
			&& matches(candidate, jml));
		if (moved) {
			container.insertBefore(moved, node || null);
			current.splice(current.indexOf(moved), 1);
			current.splice(index, 0, moved);
			update(moved, jml);
			return;
		}
		const created = create(jml, element);
		coreUtils.appendChildWithoutScriptExecution(container, created, node || null);
		current.splice(index, 0, created);
		coreEvents.triggerEvent('DOMNodeInserted', created, element, false);
	});
	for (const extra of current.slice(jmlChildren.length)) {
		extra.remove();
		coreEvents.triggerEvent('DOMNodeDeleted', extra, element, false);
	}
}

/**
 * Makes the DOM match the content document and rebuilds the PathTree.
 * @public
 */
coreResyncModule.resync = () => {
	const html = document.documentElement;
	const dom = automerge.contentDoc && automerge.contentDoc.dom;
	if (!Array.isArray(dom) || !matches(html, dom)) {
		console.error('Cannot bring the DOM in line with the document: no matching root element.');
		return;
	}
	const wasPaused = coreMutation.isPaused;
	coreMutation.pause();
	try {
		updateElement(html, dom);
		corePathTree.PathTree.create(html, null, true);
	} finally {
		if (!wasPaused) coreMutation.resume();
	}
	coreEvents.triggerEvent('resynced');
};

// After a failed DOM write, once the current task (and the delivery of any mutation records it
// queued) is done. Several failures in a row lead to one resync.
let scheduled = false;
coreEvents.addEventListener('databaseError', ({ context }) => {
	if (!context || !context.ops || scheduled) return;
	scheduled = true;
	setTimeout(() => {
		scheduled = false;
		try {
			coreResyncModule.resync();
		} catch (error) {
			console.error('Bringing the DOM in line with the document failed', error);
		}
	});
});

export const coreResync = coreResyncModule;
