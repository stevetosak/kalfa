// The session hosts: which one runs this session, and the CLI calls of each driver.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../../test/helpers.ts';
import { boosterDriver, herdrDriver, hostOf } from './host.ts';

function bin(...names: string[]): string {
	const dir = tempDir();
	for (const name of names) writeFileSync(join(dir, name), '#!/bin/sh\n', { mode: 0o755 });
	return dir;
}

/** A HOME whose machine settings give this name. */
function home(machine: string): string {
	const dir = tempDir();
	mkdirSync(join(dir, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(dir, '.config', 'kalfa', 'config.yaml'), `schema: 1\nmachine: ${machine}\n`);
	return dir;
}

test('booster comes first, Herdr second, and a host needs its program on PATH', () => {
	const both = { HOME: home('desk'), PATH: bin('booster', 'herdr'), BOOSTER_SESSION_ID: 'b1', BOOSTER_SOCKET: '/s', HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1' };
	assert.deepEqual(hostOf(both), { host: 'booster', id: 'b1', machine: 'desk' });
	assert.deepEqual(hostOf({ ...both, BOOSTER_SOCKET: '' }), { host: 'herdr', id: 'w1:p1', machine: 'desk' });
	assert.deepEqual(hostOf({ ...both, PATH: bin('herdr') }), { host: 'herdr', id: 'w1:p1', machine: 'desk' });
	assert.equal(hostOf({ PATH: bin('booster', 'herdr') }), undefined);
});

test('the booster driver waits, reads the agent session id and its idle time from list -json, and prompts', () => {
	const calls: string[][] = [];
	const driver = boosterDriver((args) => {
		calls.push(args);
		const status = (state: string) => ({ state, since: '2026-11-13T12:00:00.5+01:00' });
		return args[0] === 'list' ? JSON.stringify([{ id: 'b0' }, { id: 'b1', agent: 'claude-1', status: status('idle') }, { id: 'b2', agent: 'claude-2', status: status('working') }]) : '';
	});
	driver.waitTurnEnd('b1', 7_200_000);
	assert.deepEqual(driver.view('b1'), { agent: 'claude-1', idleSince: Date.parse('2026-11-13T11:00:00.500Z') });
	assert.deepEqual(driver.view('b2'), { agent: 'claude-2' }, 'a working agent is not idle');
	assert.deepEqual(driver.view('b0'), {}, 'a shell has no agent');
	driver.prompt('b1', 'continue');
	assert.equal(driver.promptIfReady('b1', '/clear'), undefined);
	const list = ['list', '-json'];
	assert.deepEqual(calls, [['wait', '-timeout', '7200s', 'b1'], list, list, list, ['prompt', 'b1', 'continue'], ['prompt', '-if-ready', 'b1', '/clear']]);
});

/** What execFileSync throws when a program exits with `status`. */
const exited = (status: number, stderr: string) => Object.assign(new Error('Command failed'), { status, stderr });

test('booster refuses a prompt it cannot type now with its reason; a booster without -if-ready gets the plain prompt; another fault is one', () => {
	const calls: string[][] = [];
	const answering = (error: Error) =>
		boosterDriver((args) => {
			calls.push(args);
			if (args.includes('-if-ready')) throw error;
			return '';
		});
	assert.equal(answering(exited(3, 'not ready: draft\n')).promptIfReady('b1', '/clear'), 'draft');
	assert.equal(answering(exited(3, 'not ready: a later word\n')).promptIfReady('b1', '/clear'), 'a later word');
	assert.deepEqual(calls, Array(2).fill(['prompt', '-if-ready', 'b1', '/clear']), 'nothing else is typed');
	calls.length = 0;
	const usage = 'flag provided but not defined: -if-ready\nUsage of prompt:\n  -now\n';
	assert.equal(answering(exited(2, usage)).promptIfReady('b1', '/clear'), undefined);
	assert.deepEqual(calls, [['prompt', '-if-ready', 'b1', '/clear'], ['prompt', 'b1', '/clear']]);
	calls.length = 0;
	const olderCore = 'the running core is older than -if-ready and queued the prompt: the agent gets it as its next turn\n';
	assert.equal(answering(exited(1, olderCore)).promptIfReady('b1', '/clear'), undefined);
	assert.equal(calls.length, 1, 'the older core has the prompt already');
	calls.length = 0;
	assert.throws(() => answering(exited(1, 'booster: no session b1')).promptIfReady('b1', '/clear'));
	assert.throws(() => answering(exited(2, 'booster: usage: booster prompt')).promptIfReady('b1', '/clear'), 'a usage error of another kind');
	assert.equal(calls.length, 2, 'no plain prompt after a fault');
});

test("the Herdr driver takes /clear's stall as no error, and any other failure as one", () => {
	const driver = herdrDriver(() => {
		throw new Error('agent_prompt_stalled');
	});
	assert.doesNotThrow(() => driver.prompt('w1:p1', '/clear'));
	assert.equal(driver.promptIfReady('w1:p1', '/clear'), undefined, 'Herdr cannot tell, so it types');
	assert.throws(() => driver.prompt('w1:p1', 'continue'), /stalled/);
});
