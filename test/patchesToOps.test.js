import { expect, test } from 'vitest'
import { coreUtils } from '../webstrates/coreUtils.js';

/** Applies si/sd ops (as patchesToOps makes them) to a string. */
const apply = (value, ops) => ops.reduce((text, op) => {
	const offset = op.p[op.p.length - 1];
	if ('si' in op) return text.slice(0, offset) + op.si + text.slice(offset);
	expect(text.slice(offset, offset + op.sd.length)).toBe(op.sd);
	return text.slice(0, offset) + text.slice(offset + op.sd.length);
}, value);

const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test('turns a change into ops that reproduce it', () => {
	const ops = coreUtils.patchesToOps([1, 2], 'Hello world', 'Hello, dear world!');
	expect(ops.every((op) => op.p.slice(0, 2).join() === '1,2')).toBe(true);
	expect(apply('Hello world', ops)).toBe('Hello, dear world!');
});

test('never splits an emoji, even when it shares its first half with its replacement', () => {
	for (const [before, after] of [['a👍b', 'a😀b'], ['👍🏽x', '😀🏽x'], ['😀😀😀', '😀😁😀'], ['x👍', 'x😀'], ['𝔘漢', '𝔙漢']]) {
		const ops = coreUtils.patchesToOps([0], before, after);
		for (const op of ops) expect(op.si ?? op.sd).not.toMatch(loneSurrogate);
		expect(apply(before, ops)).toBe(after);
	}
});
