'use strict';
/**
 * This modules allows other modules a more convenient way of overriding certain document
 * properties, specifically by preventing accidental infinite recursive calls and scope-binding
 * issues. On top of that, it allows modules  to override certain properties only internally, i.e.
 * so other modules will use some overriden property (e.g. document.createElement), while code
 * written in userland still will use the "regular" document.createElement.
 *
 * This module was particularly written to be used with protected mode, so elements created by
 * other modules automatically will be pre-approved while elements created in userland will not.
 */

// Directives to ESLint, so it'll allow us to use documentProxyObj and _document, which appears to
// be undefined, as they rather unorthodoxly is defined in wrapper-header.js. Also prevent ESLint
// from complaining that documentProxyObj is never used.
/* global _document documentProxyObj */
/* exported documentProxyObj */

// From: https://github.com/Webstrates/Webstrates/blob/master/client/webstrates/coreDOM.js

const coreDOMModule = {};

// This object should be passed in as the last parameter by all other modules to Element
// prototype methods, so all modules can detect when a call to one of these comes from another
// module rather than from userland. It would be better to override the Element object like we
// override the document object, but it seems to be impossible to do this meaningfully.
coreDOMModule.elementOptions = {};

//coreDOMModule.internalDocument = document;
//coreDOMModule.externalDocument = _document;

coreDOMModule.setDocuments = function(document, _document, documentProxyObj) {
	coreDOMModule.internalDocument = document;
	coreDOMModule.externalDocument = _document;

	/**
	 * Proxy object for document. The proxy is actually defined in wrapper-header.js using an empty
	 * object (documentProxyObj), which we now override with our own get trap.
	 * @param  {Object} obj  Object the property is to be accessed on. Will always be document.
	 * @param  {string} prop Name of property.
	 * @return {mixed}       The property's value. Can be anything.
	 */
	documentProxyObj.get = (obj, prop) => {
		if (prop === 'PROXY_DOCUMENT') return true;

		if (internalDocumentOverrides.has(prop)) {
			// If the requested value is a function, bind the document's context to it and bind the
			// original function as the first argument. This, for instance, allows somebody to override
			// document.createElement and still have access to the original createElement function from
			// within the new implementation.
			return typeof internalDocumentOverrides.get(prop) === 'function'
				? internalDocumentOverrides.get(prop).bind(obj, coreDOMModule.externalDocument[prop])
				: internalDocumentOverrides.get(prop);
		}

		// If the requested value is a function, bind the document's context to it.
		return typeof obj[prop] === 'function'
			? obj[prop].bind(obj)
			: obj[prop];
	};
}

const contexts = {
	INTERNAL: 0,
	BOTH: 1
};

coreDOMModule.CONTEXT = new Proxy(contexts, {
	get: (target, name) => {
		if (name in target) return target[name];
		throw new Error(`Invalid context ${name}, must be INTERNAL or BOTH`);
	}
});

const internalDocumentOverrides = new Map();


/**
 * The object in obj's prototype chain that has property as its own property.
 * @param  {Object} obj      Object.
 * @param  {string} property Name of property.
 * @return {Object}          The owner, or null.
 * @private
 */
const getPropertyOwner = (obj, property) => {
	while (obj) {
		if (Object.prototype.hasOwnProperty.call(obj, property)) return obj;
		obj = Object.getPrototypeOf(obj);
	}
	return null;
};

/**
 * Override a property on the document object, either internally or internally and externally.
 * @param  {string} property Name of property to override on document.
 * @param  {enum} context    Context, either CONTEXT.INTERNAL or CONTEXT.BOTH.
 * @param  {any} value       Any value.
 * @public
 */
coreDOMModule.overrideDocument = (property, context, value) => {
	// If the user is trying to override a property on the internal document, we save the property to
	// a map, so we can find it when it's being requested on the proxy document. If we did a
	// 'primitive' override on the document object, the override would also be active
	if (context === coreDOMModule.CONTEXT.INTERNAL) {
		if (internalDocumentOverrides.has(property))
			throw new Error('Property has already been overriden');

		return internalDocumentOverrides.set(property, value);
	}

	if (context === coreDOMModule.CONTEXT.BOTH) {
		if (typeof value === 'function') {
			// If the requested value is a function, bind the document's context to it and bind the
			// original function as the first argument. This, for instance, allows somebody to override
			// document.createElement and still have access to the original createElement function from
			// within the new implementation.
			// The override is installed where the property resides: on the document if it has its own,
			// otherwise on the prototype that defines it (e.g. Document.prototype for importNode). An
			// own property on the document would shadow overrides that strate code later installs on
			// the prototype (e.g. `Document.prototype.importNode = ...`); this way they wrap ours.
			const externalDocument = coreDOMModule.externalDocument;
			const owner = getPropertyOwner(externalDocument, property) || externalDocument;
			const originalProperty = owner[property];
			owner[property] = function(...args) {
				// Other documents (e.g. from createHTMLDocument) share the prototype.
				const target = this instanceof Document ? this : externalDocument;
				return value.call(target, originalProperty.bind(target), ...args);
			};
		} else {
			coreDOMModule.externalDocument[property] = value;
		}
		return;
	}

	throw new Error('Invalid context', context);
};



export const coreDOM = coreDOMModule;
