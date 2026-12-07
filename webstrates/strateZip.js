'use strict';

// A strate as a zip file: index.html, data.json, meta.json and its assets. Used by
// webstrate.exportToZip() and the service worker's ?dl.

import { BlobReader, BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js";
import jsonmlTools from "jsonml-tools";

const strateZipModule = {};

/**
 * @param {Repo} repo
 * @param {object} rootDoc The strate's root document (for meta.json).
 * @param {object} contentDoc The content document (or a version of it).
 * @return {Promise<Blob>}
 */
strateZipModule.toBlob = async (repo, rootDoc, contentDoc) => {
	let html = jsonmlTools.toXML(contentDoc.dom ?? ['html', {}, ['head', {}], ['body', {}]], []);
	html = html.replace(/ __wid="[^"]*"/g, "");
	const zipWriter = new ZipWriter(new BlobWriter("application/zip"));
	await zipWriter.add("index.html", new TextReader(html));
	if (contentDoc.data) {
		await zipWriter.add("data.json", new TextReader(JSON.stringify(contentDoc.data)));
	}
	if (rootDoc.meta) {
		await zipWriter.add("meta.json", new TextReader(JSON.stringify(rootDoc.meta)));
	}
	// An asset added again under the same name replaces the earlier one (as when served).
	const assets = new Map((contentDoc.assets || []).map((asset) => [asset.fileName, asset]));
	for (const asset of assets.values()) {
		const handle = await repo.find(`automerge:${asset.id}`);
		const assetDoc = await handle.doc();
		const blob = new Blob([assetDoc.data], { type: assetDoc.mimeType || assetDoc.mimetype });
		await zipWriter.add(asset.fileName, new BlobReader(blob));
	}
	return zipWriter.close();
};

export const strateZip = strateZipModule;
