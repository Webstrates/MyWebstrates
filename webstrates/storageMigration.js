'use strict';

// Migrates local data from automerge-repo 2 to 3 (MIGRATION.md §4.8). Reads the
// automerge-repo 2.x IndexedDB database directly, without any v2 dependency, and imports every
// document into the Repo 3 under its original ID. The v2 database is only read, never modified,
// so it remains as a backup.

import * as Automerge from '@automerge/automerge/slim';

const V2_DATABASE = 'automerge';
const V2_STORE = 'documents';
const MIGRATION_DATABASE = 'mywebstrates-migration';
const MIGRATION_STORE = 'done';

const CHUNK_TYPES = ['snapshot', 'incremental'];

const storageMigrationModule = {};

storageMigrationModule.V2_DATABASE = V2_DATABASE;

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

const openMigrationDatabase = (idb) =>
	new Promise((resolve, reject) => {
		const request = idb.open(MIGRATION_DATABASE, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(MIGRATION_STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

const migrationRecord = (idb, value) =>
	openMigrationDatabase(idb).then(
		(db) =>
			new Promise((resolve, reject) => {
				const transaction = db.transaction(MIGRATION_STORE, value === undefined ? 'readonly' : 'readwrite');
				const store = transaction.objectStore(MIGRATION_STORE);
				const request = value === undefined ? store.get('v2-to-v3') : store.put(value, 'v2-to-v3');
				transaction.oncomplete = () => {
					db.close();
					resolve(request.result);
				};
				transaction.onerror = () => {
					db.close();
					reject(transaction.error);
				};
			})
	);

/**
 * Runs the migration once per browser profile. Documents that failed are retried on the next
 * start; the v2 database is kept either way.
 */
storageMigrationModule.migrateOnce = async (repo, idb = indexedDB) => {
	const done = await migrationRecord(idb);
	if (done?.complete) return { alreadyDone: true };
	const started = performance.now();
	const result = await storageMigrationModule.migrate(repo, idb);
	const complete = result.failed.length === 0;
	await migrationRecord(idb, { complete, at: Date.now(), migrated: result.migrated.length, failed: result.failed.length });
	if (result.migrated.length || result.failed.length) {
		console.log(`Migrated ${result.migrated.length} documents from automerge-repo 2 storage in ${Math.round(performance.now() - started)} ms` +
			(complete ? '' : `; ${result.failed.length} failed and will be retried`));
	}
	return result;
};

export const storageMigration = storageMigrationModule;
