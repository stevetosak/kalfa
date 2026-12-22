// What an agent's shell is refused of the setup, and what its shim lets start
// Node for it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli/main.ts';
import { refusedToAgent } from '../src/modules/operators-commands.ts';
import { captureIo, tempDir } from './helpers.ts';
import { shimIn } from './shim-fixtures.ts';

const REFUSED = [
	'kalfa agents add .',
	'kalfa agent add .',
	'kalfa agents remove one',
	'kalfa setup enable meter',
	'cd /x && kalfa  setup\tdisable memory --json',
	'node dist/kalfa.mjs agents \\\n add .',
	'kalfa "agents" \'add\' .',
	'kalfa agents add . # --dry-run',
	'kalfa agents add .; echo --dry-run',
	'kalfa agents add . "$(echo --dry-run)"',
	'kalfa agents add -- --dry-run',
	'kalfa agents add . --dry-run-not',
	'kalfa agents add . --dry-run && kalfa agents add .',
];
const FREE = [
	'kalfa agents list --json',
	'kalfa agents request new --to one --summary "Add it"',
	'kalfa setup modules',
	'kalfa setup install',
	'kalfa setup doctor --json',
	'kalfa agents add --help',
	'kalfa agents add . --name one --dry-run --json',
	'kalfa setup enable meter --dry-run | head -5',
	'git remote add origin x',
	'git worktree remove x',
];

test('an agent is refused the four commands, and neither the lists nor what writes nothing for sure', () => {
	for (const command of REFUSED) assert.match(refusedToAgent(command) ?? '', /^kalfa refused: .* is the Operator's alone/, command);
	for (const command of FREE) assert.equal(refusedToAgent(command), undefined, command);
});

test('the hook refuses with the Module agents off too', async () => {
	const env = { HOME: tempDir() };
	mkdirSync(join(env.HOME, '.config/kalfa'), { recursive: true });
	writeFileSync(join(env.HOME, '.config/kalfa/config.yaml'), 'schema: 1\nmodules-off: [agents, memory, sync]\n');
	const cwd = tempDir();
	const io = captureIo(cwd, env, JSON.stringify({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'kalfa agents add .' }, cwd }));
	await main(['setup', 'hook', 'claude', 'command.before'], io);
	assert.match([...io.stdout, ...io.stderr].join('\n'), /kalfa refused: 'agents add' is the Operator's alone/);
});

test('the shim starts Node for each refused command and for no other of kalfa', () => {
	const dir = tempDir();
	const shim = shimIn(dir);
	const stub = join(dir, 'node-stub');
	writeFileSync(stub, '#!/bin/sh\necho ran\n');
	chmodSync(stub, 0o755);
	const home = tempDir();
	mkdirSync(join(home, '.cache/kalfa'), { recursive: true });
	writeFileSync(join(home, '.cache/kalfa/events'), 'prompt.submit\n');
	const starts = (command: string) => {
		const { stdout, stderr } = spawnSync('bash', [shim, 'claude', 'command.before'], { cwd: home, input: JSON.stringify({ tool_input: { command } }), env: { PATH: process.env.PATH, HOME: home, KALFA_NODE: stub }, encoding: 'utf8' });
		assert.equal(stderr, '');
		return stdout !== '';
	};
	for (const command of REFUSED) assert.equal(starts(command), true, command);
	for (const command of ['kalfa agents list', 'kalfa setup install', 'kalfa setup modules', 'git remote add origin x', 'npm test']) assert.equal(starts(command), false, command);
});
