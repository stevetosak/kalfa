import { test } from 'node:test';
test('fails on purpose', () => {
	throw new Error('on purpose');
});
