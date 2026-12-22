import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gapIn, newest, testCounts } from '../scripts/macos-checks.ts';

const summary = (tests: number, pass: number, skipped: number): string => `✔ a test (1ms)\nℹ tests ${tests}\nℹ suites 0\nℹ pass ${pass}\nℹ fail 0\nℹ cancelled 0\nℹ skipped ${skipped}\nℹ todo 0\nℹ duration_ms 12.5\n`;

test('the checks on a Mac take a run of tests as passed only when each test ran', () => {
	assert.deepEqual(testCounts(summary(12, 12, 0)), { tests: 12, pass: 12, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
	assert.equal(gapIn(testCounts(summary(12, 12, 0))), undefined);
	assert.equal(gapIn(testCounts(summary(12, 11, 1))), '1 of 12 tests did not run');
	assert.equal(gapIn(testCounts(summary(0, 0, 0))), 'no test ran');
	assert.equal(gapIn(testCounts('')), 'no test ran');
});

test('the checks on a Mac take the newest Node of a major version', () => {
	assert.equal(newest(['/n/v22.9.0/bin/node', '/n/v22.22.3/bin/node', '/n/v22.13.0/bin/node']), '/n/v22.22.3/bin/node');
	assert.equal(newest([]), undefined);
});
