'use strict';

// P2P between two devices (separate browser profiles) without a sync server: each opens the P2P
// page (/p2p), the pages connect over WebRTC (the offer and answer are passed by the test instead
// of QR codes), and strates sync between the devices through them.

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SAFARI, startEnvironment, waitForFunction } from './harness.js';

// Not in Safari: it needs two browsers at once, and safaridriver allows one session.
describe.skipIf(SAFARI)('P2P between two devices', () => {
	let laptop, phone, laptopP2P, phoneP2P, id, laptopPage, phonePage;

	beforeAll(async () => {
		laptop = await startEnvironment();
		phone = await startEnvironment();
		await laptop.installServiceWorker();
		await phone.installServiceWorker();
	}, 120000);

	afterAll(async () => {
		await laptop?.stop();
		await phone?.stop();
	});

	async function openP2P(env, label) {
		const page = await env.newPage(label);
		await page.goto(`${env.origin}/p2p`);
		expect(await waitForFunction(page, () => window.p2p, 15000)).toBe(true);
		return page;
	}

	test('the P2P pages connect over WebRTC', async () => {
		laptopP2P = await openP2P(laptop, 'laptop-p2p');
		phoneP2P = await openP2P(phone, 'phone-p2p');
		const offer = await laptopP2P.evaluate(() => window.p2p.createChallenge());
		const answer = await phoneP2P.evaluate((o) => window.p2p.createResponse(o), offer);
		await laptopP2P.evaluate((a) => window.p2p.processResponse(a), answer);
		for (const page of [laptopP2P, phoneP2P]) {
			expect(await waitForFunction(page, () => window.p2p.connected.then(() => true), 20000)).toBe(true);
		}
	}, 60000);

	test('a strate made on one device opens on the other', async () => {
		const url = await laptop.newStrate();
		id = url.match(/\/s\/([^/@]+)/)[1];
		laptopPage = await laptop.openStrate(url, 'laptop');
		await laptopPage.evaluate(() => (document.body.innerHTML = '<h1 id="title">made on the laptop</h1>'));
		phonePage = await phone.openStrate(`${phone.origin}/s/${id}/`, 'phone');
		expect(await waitForFunction(phonePage, () => document.getElementById('title')?.textContent === 'made on the laptop', 20000)).toBe(true);
	}, 60000);

	test('live edits flow both ways', async () => {
		await laptopPage.evaluate(() => (document.getElementById('title').textContent = 'edited on the laptop'));
		expect(await waitForFunction(phonePage, () => document.getElementById('title')?.textContent === 'edited on the laptop', 10000)).toBe(true);
		await phonePage.evaluate(() => document.body.appendChild(Object.assign(document.createElement('p'), { id: 'phone', textContent: 'from the phone' })));
		expect(await waitForFunction(laptopPage, () => document.getElementById('phone')?.textContent === 'from the phone', 10000)).toBe(true);
	}, 30000);

	// The phone answered the WebRTC offer, so this direction needs the connection it opened on the
	// second data channel.
	test('a strate made on the answering device opens on the offering one', async () => {
		const url = await phone.newStrate();
		const phoneId = url.match(/\/s\/([^/@]+)/)[1];
		const phoneOwn = await phone.openStrate(url, 'phone-own');
		await phoneOwn.evaluate(() => (document.body.innerHTML = '<h1 id="title">made on the phone</h1>'));
		const laptopView = await laptop.openStrate(`${laptop.origin}/s/${phoneId}/`, 'laptop-view');
		expect(await waitForFunction(laptopView, () => document.getElementById('title')?.textContent === 'made on the phone', 20000)).toBe(true);
		await laptopView.evaluate(() => (document.getElementById('title').textContent = 'edited on the laptop'));
		expect(await waitForFunction(phoneOwn, () => document.getElementById('title')?.textContent === 'edited on the laptop', 10000)).toBe(true);
	}, 60000);
});
