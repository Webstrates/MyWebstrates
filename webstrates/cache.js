import { globalObject } from './globalObject.js';
import {coreRepo} from './coreRepo.js';

const cacheObjectModule = {};

const publicObject = {};

cacheObjectModule.publicObject = publicObject;
globalObject.publicObject.cache = publicObject;

Object.defineProperty(publicObject, 'enable', {
	get: () => enable,
	set: () => { throw new Error('Internal enable method should not be modified'); },
	// If enumerable is 'true', Puppeteer tests fail as `window.webstrate` is suddenly undefined
	// due to the circular reference.
	enumerable: false
});

Object.defineProperty(publicObject, 'disable', {
	get: () => disable,
	set: () => { throw new Error('Internal disable method should not be modified'); },
	// If enumerable is 'true', Puppeteer tests fail as `window.webstrate` is suddenly undefined
	// due to the circular reference.
	enumerable: false
});

Object.defineProperty(publicObject, 'clear', {
	get: () => clear,
	set: () => { throw new Error('Internal clear method should not be modified'); },
	// If enumerable is 'true', Puppeteer tests fail as `window.webstrate` is suddenly undefined
	// due to the circular reference.
	enumerable: false
});

Object.defineProperty(publicObject, 'cached', {
	get: () => {
		if (!automerge.contentDoc.cache) return {};
		return structuredClone(automerge.contentDoc.cache);
	},
	set: () => { throw new Error('Cached cannot directly be modified'); },
	// If enumerable is 'true', Puppeteer tests fail as `window.webstrate` is suddenly undefined
	// due to the circular reference.
	enumerable: false
});

Object.defineProperty(publicObject, 'enabled', {
	get: () => automerge.rootDoc.meta.caching ? true : false,
	set: () => { throw new Error('Internal enabled method should not be modified'); },
	// If enumerable is 'true', Puppeteer tests fail as `window.webstrate` is suddenly undefined
	// due to the circular reference.
	enumerable: false
});


Object.defineProperty(publicObject, 'remove', {
	get: () => remove,
	set: () => { throw new Error('Internal remove method should not be modified'); },
	// If enumerable is 'true', Puppeteer tests fail as `window.webstrate` is suddenly undefined
	// due to the circular reference.
	enumerable: false
})

function remove(url) {
	if (!automerge.contentDoc.cache || !automerge.contentDoc.cache[url]) throw new Error(`${url} is not cached`);
	coreRepo.change(automerge.contentHandle, d => delete d.cache[url]);
}

function enable() {
	coreRepo.change(automerge.rootHandle, d => {
		d.meta.caching = true
	});
	coreRepo.change(automerge.contentHandle, d => {
		if (!d.cache)	d.cache = {};
	})
}

function disable() {
	coreRepo.change(automerge.rootHandle, d => d.meta.caching = false);
}

function clear()
{
	coreRepo.change(automerge.contentHandle, d => d.cache = {});
}


