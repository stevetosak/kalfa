// The session hosts: which one runs this session, and the CLI calls of each driver.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../test/helpers.ts';
import { boosterDriver, herdrDriver, hostOf } from './host.ts';

function bin(...names: string[]): string {
	const dir = tempDir();
	for (const name of names) writeFileSync(join(dir, name), '#!/bin/sh\n', { mode: 0o755 });
	return dir;
}

test('booster comes first, Herdr second, and a host needs its program on PATH', () => {
	const both = { PATH: bin('booster', 'herdr'), BOOSTER_SESSION_ID: 'b1', BOOSTER_SOCKET: '/s', HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1' };
	assert.deepEqual(hostOf(both), { host: 'booster', id: 'b1' });
	assert.deepEqual(hostOf({ ...both, BOOSTER_SOCKET: '' }), { host: 'herdr', id: 'w1:p1' });
	assert.deepEqual(hostOf({ ...both, PATH: bin('herdr') }), { host: 'herdr', id: 'w1:p1' });
	assert.equal(hostOf({ PATH: bin('booster', 'herdr') }), undefined);
});

test('the booster driver waits, reads the agent session id from list -json, and prompts', () => {
	const calls: string[][] = [];
	const driver = boosterDriver((args) => {
		calls.push(args);
		return args[0] === 'list' ? JSON.stringify([{ id: 'b0' }, { id: 'b1', agent: 'claude-1' }]) : '';
	});
	driver.waitTurnEnd('b1', 7_200_000);
	assert.equal(driver.agentSession('b1'), 'claude-1');
	assert.equal(driver.agentSession('b0'), undefined, 'a shell has no agent');
	driver.prompt('b1', '/clear');
	assert.deepEqual(calls, [['wait', '-timeout', '7200s', 'b1'], ['list', '-json'], ['list', '-json'], ['prompt', 'b1', '/clear']]);
});

test("the Herdr driver takes /clear's stall as no error, and any other failure as one", () => {
	const driver = herdrDriver(() => {
		throw new Error('agent_prompt_stalled');
	});
	assert.doesNotThrow(() => driver.prompt('w1:p1', '/clear'));
	assert.throws(() => driver.prompt('w1:p1', 'continue'), /stalled/);
});
