'use strict';

// Error surface for failed document writes (report.md §3.4), modelled on Webstrates'
// databaseErrors.js:
//   webstrate.on('databaseError', (message, documentId) => ...)  any failed write
//   webstrate.on('editingError', (type, parentElement) => ...)   per DOM op that was not saved
// type is the op type ('li', 'ld', 'oi', 'od', 'si', 'sd'), as upstream.

import { coreEvents } from './coreEvents.js';
import { coreRepo } from './coreRepo.js';
import { corePathTree } from './corePathTree.js';
import { globalObject } from './globalObject.js';

const databaseErrorsModule = {};

const OP_TYPES = ['si', 'sd', 'oi', 'od', 'li', 'ld'];

coreEvents.createEvent('databaseError');
globalObject.createEvent('databaseError');
globalObject.createEvent('editingError');

coreRepo.addWriteErrorListener((error, handle, context) => {
	coreEvents.triggerEvent('databaseError', { error, documentId: handle?.documentId, context });
});

coreEvents.addEventListener('databaseError', ({ error, documentId, context }) => {
	globalObject.triggerEvent('databaseError', error?.message ?? String(error), documentId);
	if (!context?.ops) return;
	for (const op of context.ops) {
		let parentElement;
		try {
			[, , parentElement] = corePathTree.PathTree.elementAtPath(document.documentElement, op.p);
		} catch (e) {
			// The element may already be gone.
		}
		const type = OP_TYPES.find((opType) => opType in op);
		globalObject.triggerEvent('editingError', type, parentElement);
	}
});

export const databaseErrors = databaseErrorsModule;
