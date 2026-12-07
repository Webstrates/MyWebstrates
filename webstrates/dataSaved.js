'use strict';

// webstrate.dataSaved(): resolves once the changes made so far (including DOM edits made in the
// same task) are saved, so e.g. the page can be closed or reloaded without losing them. Upstream
// waits for the server to acknowledge them; here the changes are saved once they are stored locally,
// and they reach peers and sync servers from there. Rejects if a change could not be stored.

import { globalObject } from './globalObject.js';
import { coreRepo } from './coreRepo.js';

Object.defineProperty(globalObject.publicObject, 'dataSaved', {
	get: () => () => new Promise((resolve, reject) => {
		// After the mutation observers have turned DOM edits from the same task into changes.
		setTimeout(async () => {
			try {
				await coreRepo.whenWritten();
				await automerge.repo.flush();
				resolve();
			} catch (error) {
				reject(error);
			}
		}, 0);
	}),
	set: () => { throw new Error('dataSaved cannot be overwritten'); },
	enumerable: true
});
