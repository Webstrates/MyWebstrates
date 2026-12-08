import { expect, test } from 'vitest'
import { coreUtils } from '../webstrates/coreUtils.js';

test('relative iframe addresses are resolved for version pages', () => {
	const dom = ['html', {}, ['body', {},
		['iframe', { src: '../other@sync.example.net/', style: 'x' }],
		['IFRAME', { src: '/s/absolute/' }],
		['iframe', { src: 'https://example.com/' }],
		['img', { src: '../picture.png' }],
		'text']];
	const resolved = coreUtils.resolveFrameSources(dom, 'https://host/app/s/strate/');
	expect(resolved).toEqual(['html', {}, ['body', {},
		['iframe', { src: '/app/s/other@sync.example.net/', style: 'x' }],
		['IFRAME', { src: '/s/absolute/' }],
		['iframe', { src: 'https://example.com/' }],
		['img', { src: '../picture.png' }],
		'text']]);
	expect(dom[2][2][1].src).toBe('../other@sync.example.net/'); // a copy
});
