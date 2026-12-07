'use strict';

// Strates made from prototypes: zip files with an index.html and assets (e.g. from ?dl). Used by the
// service worker's /new?prototypeUrl= and webstrate.newFromPrototypeFile()/newFromPrototypeURL().

import { BlobReader, BlobWriter, TextWriter, ZipReader } from "@zip.js/zip.js";
import * as parse5 from "parse5";
import mime from "mime";
import { jsonmlAdapter } from "./jsonml-adapter.js";
import { coreRepo } from './coreRepo.js';

const prototypesModule = {};

/**
 * Reads a prototype zip: its index.html becomes the DOM, every other file an asset (stored as a
 * document in the repo). Folders in the zip are ignored.
 * @param {Repo} repo
 * @param {Blob} zipBlob
 * @return {Promise<{dom: Array|undefined, assets: object[]}>} dom is undefined without index.html.
 */
prototypesModule.readZip = async (repo, zipBlob) => {
	const zip = new ZipReader(new BlobReader(zipBlob));
	const entries = (await zip.getEntries()).filter((entry) => !entry.directory);
	entries.forEach(e => e.filename = e.filename.split('/').pop());
	let dom;
	const indexHtmlEntry = entries.find(e => e.filename === "index.html");
	if (indexHtmlEntry) {
		const html = await indexHtmlEntry.getData(new TextWriter());
		dom = parse5.parse(html, { treeAdapter: jsonmlAdapter })[0];
	}
	const assets = [];
	for (const entry of entries) {
		if (entry.filename === "index.html") continue;
		const blob = await entry.getData(new BlobWriter());
		const data = new Uint8Array(await blob.arrayBuffer());
		const assetHandle = await repo.create();
		const mimeType = mime.getType(entry.filename);
		await coreRepo.change(assetHandle, d => {
			d.data = data;
			d.mimetype = mimeType;
			d.fileName = entry.filename;
		});
		assets.push({ id: assetHandle.documentId, fileName: entry.filename, mimeType });
	}
	await zip.close();
	return { dom, assets };
};

/**
 * Creates a strate (a root and a content document).
 * @param {Repo} repo
 * @param {object} content
 * @param {Array} content.dom JsonML of the html element.
 * @param {object[]} [content.assets]
 * @return {Promise<DocHandle>} The new strate's root handle.
 */
prototypesModule.createStrate = async (repo, { dom, assets = [] }) => {
	const rootHandle = await repo.create();
	const contentHandle = await repo.create();
	await coreRepo.change(contentHandle, d => {
		d.assets = assets;
		d.data = {};
		d.dom = dom;
	});
	await coreRepo.change(rootHandle, d => {
		d.meta = { federations: [] };
		d.content = contentHandle.documentId;
	});
	return rootHandle;
};

export const prototypes = prototypesModule;
