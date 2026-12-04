import { expect, test } from 'vitest'
import { coreUtils } from '../webstrates/coreUtils.js';

test('sync servers use wss://', () => {
	expect(coreUtils.syncServerUri('sync.webstrates.net')).toBe('wss://sync.webstrates.net');
	expect(coreUtils.syncServerUri('example.com:8443')).toBe('wss://example.com:8443');
	expect(coreUtils.syncServerUri('localhost.example.com')).toBe('wss://localhost.example.com');
});

test('loopback sync servers use ws://', () => {
	expect(coreUtils.syncServerUri('localhost:8081')).toBe('ws://localhost:8081');
	expect(coreUtils.syncServerUri('localhost')).toBe('ws://localhost');
	expect(coreUtils.syncServerUri('127.0.0.1:8081')).toBe('ws://127.0.0.1:8081');
	expect(coreUtils.syncServerUri('[::1]:8081')).toBe('ws://[::1]:8081');
	expect(coreUtils.syncServerUri('sync.localhost:8081')).toBe('ws://sync.localhost:8081');
});
