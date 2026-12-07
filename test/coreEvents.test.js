import { expect, test } from 'vitest';
import { coreEvents } from '../webstrates/coreEvents.js';

// Upstream a45d700: an event named like an Object.prototype method shadowed hasOwnProperty.
test('eventExists works after an event named hasOwnProperty is created', () => {
	coreEvents.createEvent('hasOwnProperty');
	expect(coreEvents.eventExists('hasOwnProperty')).toBe(true);
	expect(coreEvents.eventExists('noSuchEvent')).toBe(false);
});
