// The names in a `modules:` list that are gone (ADR 0007): they turn on the
// Module that has their work now, and one notice says what to write.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentNames, listNotice, standIn } from '../src/core/listed-modules.ts';

test('a name that is gone stands for the Module of today, once', () => {
	assert.equal(standIn('requests'), 'agents');
	assert.equal(standIn('plans'), 'planner');
	assert.equal(standIn('toString'), 'toString', 'an inherited key is no name');
	assert.deepEqual(currentNames(['requests', 'memory', 'agents']), ['agents', 'memory']);
});

test('the notice names the list and the new name, and is not there for a list of today', () => {
	const isCore = (name: string) => name === 'planner';
	const machine = { where: 'modules: of the machine settings', names: ['memory', 'requests'] };
	assert.equal(listNotice([machine, { where: 'modules: of kalfa.yaml', names: ['agents'] }], isCore), 'modules: of the machine settings names requests, which is now agents; write agents in its place');
	assert.equal(listNotice([{ where: 'x', names: ['agents'] }], isCore), undefined);
	assert.match(listNotice([{ where: 'x', names: ['planner'] }], isCore) ?? '', /^x names planner; the core Module planner is always on, so the name can go$/);
});
