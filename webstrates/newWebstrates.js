'use strict';

// webstrate.newFromPrototypeFile() and webstrate.newFromPrototypeURL(): a strate from a prototype
// zip (an index.html and assets, e.g. from ?dl). As upstream, the target is this strate unless
// another is named; this strate's content is then replaced and the page reloads. Strate IDs cannot
// be chosen here, so naming any other ID makes a new strate, whose ID the promise resolves to.

import { globalObject } from './globalObject.js';
import { coreRepo } from './coreRepo.js';
import { coreUtils } from './coreUtils.js';
import { prototypes } from './prototypes.js';
import { versioning } from './coreVersioning.js';

/**
 * @param {Blob} zipBlob
 * @param {string} [targetId] This strate's ID (default) or another, for a new strate.
 * @param {object} [options] noreload: do not reload after replacing this strate; openInNewTab:
 *   open a new strate.
 * @return {Promise<string>} The ID of the strate made or replaced.
 */
async function fromPrototype(zipBlob, targetId, options = {}) {
	const prototype = await prototypes.readZip(automerge.repo, zipBlob);
	if (!prototype.dom) throw new Error('The prototype has no index.html');
	const webstrateId = coreUtils.getLocationObject().webstrateId;
	if (targetId === undefined || targetId === webstrateId) {
		await coreRepo.change(automerge.contentHandle, (doc) => versioning.replaceDocument(doc, {
			dom: prototype.dom,
			assets: prototype.assets
		}));
		await automerge.repo.flush();
		if (!options.noreload) document.location.reload();
		return webstrateId;
	}
	const rootHandle = await prototypes.createStrate(automerge.repo, prototype);
	await automerge.repo.flush();
	if (options.openInNewTab) {
		window.open(coreUtils.appPath(`s/${rootHandle.documentId}/`), '_blank');
	}
	return rootHandle.documentId;
}

/**
 * Asks the user for a prototype zip file (.zip or .wsa).
 * @public
 */
globalObject.publicObject.newFromPrototypeFile = (targetId, options) => new Promise((resolve, reject) => {
	const input = document.createElement('input');
	input.setAttribute('name', 'file');
	input.setAttribute('type', 'file');
	input.setAttribute('accept', '.zip,.wsa');
	input.addEventListener('change', () => {
		const file = input.files.item(0);
		if (!file) return reject(new Error('No file selected'));
		fromPrototype(file, targetId, options).then(resolve, reject);
	});
	input.click();
});

/**
 * Fetches a prototype zip file from a URL (relative to this page).
 * @public
 */
globalObject.publicObject.newFromPrototypeURL = async (url, targetId, options) => {
	const response = await fetch(new URL(url, location.href), { credentials: 'same-origin' });
	if (!response.ok) throw new Error(`Could not fetch the prototype: ${response.status} ${response.statusText}`);
	return fromPrototype(await response.blob(), targetId, options);
};
