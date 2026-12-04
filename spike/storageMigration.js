'use strict';

// Prototype of the v2 -> v3 local storage migration (MIGRATION.md §4.8).
// Reads the automerge-repo 2.x IndexedDB database directly, without any v2 dependency,
// and imports every document into a Repo 3 under its original ID. The v2 database is
// only read, never modified.

import * as Automerge from '@automerge/automerge';

export const V2_DATABASE = 'automerge';
export const V2_STORE = 'documents';

const CHUNK_TYPES = ['snapshot', 'incremental'];

const storageMigrationModule = {};

/** Resolves to true if the v2 database exists (without creating it as a side effect). */
storageMigrationModule.hasV2Database = async (idb = indexedDB) => {
	if (idb.databases) {
		const databases = await idb.databases();
		return databases.some((db) => db.name === V2_DATABASE);
	}
	// No databases() (older Firefox): open and check whether an upgrade was needed.
	return new Promise((resolve, reject) => {
		let created = false;
		const request = idb.open(V2_DATABASE);
		request.onupgradeneeded = () => {
			created = true;
			request.transaction.abort();
		};
		request.onsuccess = () => {
			request.result.close();
			resolve(true);
		};
		request.onerror = () => (created ? resolve(false) : reject(request.error));
	});
};

/**
 * Reads all document chunks from the v2 database, grouped by document ID.
 * Skips sync states and the storage adapter ID.
 * @returns {Promise<Map<string, Uint8Array[]>>} documentId -> chunks, snapshots first
 */
storageMigrationModule.readV2Chunks = (idb = indexedDB) =>
	new Promise((resolve, reject) => {
		const request = idb.open(V2_DATABASE);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(V2_STORE)) {
				db.close();
				resolve(new Map());
				return;
			}
			const chunks = new Map();
			const transaction = db.transaction(V2_STORE, 'readonly');
			const cursorRequest = transaction.objectStore(V2_STORE).openCursor();
			cursorRequest.onsuccess = () => {
				const cursor = cursorRequest.result;
				if (!cursor) return;
				const [documentId, type] = cursor.key;
				if (CHUNK_TYPES.includes(type) && cursor.value?.binary) {
					if (!chunks.has(documentId)) chunks.set(documentId, []);
					chunks.get(documentId).push({ type, binary: new Uint8Array(cursor.value.binary) });
				}
				cursor.continue();
			};
			transaction.oncomplete = () => {
				db.close();
				const sorted = new Map();
				for (const [documentId, list] of chunks) {
					list.sort((a, b) => CHUNK_TYPES.indexOf(a.type) - CHUNK_TYPES.indexOf(b.type));
					sorted.set(documentId, list.map((chunk) => chunk.binary));
				}
				resolve(sorted);
			};
			transaction.onerror = () => {
				db.close();
				reject(transaction.error);
			};
		};
	});

/** Loads a document from its stored chunks (a snapshot and/or incremental changes). */
storageMigrationModule.loadFromChunks = (chunks) => {
	let doc = Automerge.init();
	for (const chunk of chunks) doc = Automerge.loadIncremental(doc, chunk);
	return doc;
};

/**
 * Imports every v2 document into `repo`, keeping document IDs. Fails per document, never
 * as a whole.
 * @returns {Promise<{migrated: string[], skipped: string[], failed: {documentId: string, error: Error}[]}>}
 */
storageMigrationModule.migrate = async (repo, idb = indexedDB) => {
	const result = { migrated: [], skipped: [], failed: [] };
	if (!(await storageMigrationModule.hasV2Database(idb))) return result;
	const allChunks = await storageMigrationModule.readV2Chunks(idb);
	for (const [documentId, chunks] of allChunks) {
		try {
			const doc = storageMigrationModule.loadFromChunks(chunks);
			if (Automerge.getHeads(doc).length === 0) {
				result.skipped.push(documentId);
				continue;
			}
			// Importing into an existing ID merges, so re-running the migration is harmless.
			await repo.import(Automerge.save(doc), { docId: documentId });
			result.migrated.push(documentId);
		} catch (error) {
			console.error(`Failed to migrate document ${documentId}`, error);
			result.failed.push({ documentId, error });
		}
	}
	await repo.flush();
	return result;
};

export const storageMigration = storageMigrationModule;
