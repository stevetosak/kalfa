// The tree of commands (ADR 0007): the names, the help for each audience, a
// Module that is off, a wrong name, and the count of the old names.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commands, main } from '../src/cli/main.ts';
import { entriesOf } from '../src/cli/tree.ts';
import { isCoreModule, moduleFolders } from '../src/core/module-source.ts';
import { modulesRoot } from '../src/core/package-root.ts';
import { countOldName, oldNamesUsed } from '../src/core/old-names.ts';
import { captureIo, factLines, gitRepo, tempDir, tempRepo } from './helpers.ts';

/** The environment of a machine whose settings turn on `modules`. */
const machineWith = (...modules: string[]) => ({ HOME: tempRepo({ '.config/kalfa/config.yaml': `schema: 1\nmodules: [${modules.join(', ')}]\n` }) });

async function run(args: string[], env: NodeJS.ProcessEnv = { HOME: tempDir() }, cwd = tempDir()) {
	const io = captureIo(cwd, env);
	const code = await main(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

const entries = entriesOf(commands);

test('every command has one name, which starts with its Module, and a short summary', () => {
	const names = [...entries.map(({ name }) => name), ...entries.flatMap(({ old }) => old.map(({ name }) => name))];
	assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), [], 'a name for two commands');
	for (const { name, module, command } of entries) {
		if (module) assert.ok(name.startsWith(`${module.name} `), name);
		assert.ok(command.summary.length <= 60, `${name}: ${command.summary.length} characters`);
	}
	for (const { name, summary } of commands.modules) assert.ok(summary.length <= 80, `${name}: ${summary.length} characters`);
	assert.deepEqual(entries.filter(({ module }) => !module).map(({ name }) => name.split(' ')[0]).filter((name, i, all) => all.indexOf(name) === i), ['defer', 'notes'], 'ADR 0006 takes these two away');
});

test('a Module that the tree shows as always on is a core Module, or has no Module folder', () => {
	const folders = new Set(moduleFolders([modulesRoot({})]));
	for (const { name, core } of commands.modules) assert.equal(core === true, !folders.has(name) || isCoreModule(modulesRoot({}), name), name);
	assert.deepEqual(commands.modules.filter(({ core }) => core).map(({ name }) => name), ['planner', 'setup', 'rules']);
});

test('kalfa --help names the Modules by whether they are on, and no command of an agent', async () => {
	const { code, out } = await run(['--help'], machineWith('memory', 'requests'));
	assert.equal(code, 0);
	assert.match(out, /\nAlways on\n {2}planner {3}.*\n {2}setup .*\n {2}rules .*\n\nOn here\n {2}agents .*\n {2}memory .*\n {2}sync .*\n\nOff here\n {2}herdr /);
	assert.match(out, /\n {2}defer list /);
	assert.doesNotMatch(out, /defer add|\n {2}notes /);
	assert.match(out, /\nkalfa --help --agent +also what agents and programs run$/);
	assert.match((await run(['--help', '--agent'])).out, /\n {2}defer add .* \(agent\)\n[^]*\n {2}notes .* \(program\)/);
});

test('the help stays when the settings cannot be read', async () => {
	const { code, out } = await run(['--help'], { HOME: tempRepo({ '.config/kalfa/config.yaml': 'schema: 9\n' }) });
	assert.equal(code, 0);
	assert.match(out, /cannot be read \(kalfa setup doctor\)\n {2}agents /);
});

test("a Module's help shows a person's commands; --agent and an agent's shell show all", async () => {
	for (const args of [['planner'], ['planner', '--help']]) {
		const { code, out } = await run(args);
		assert.equal(code, 0);
		assert.match(out, /^kalfa planner · .*\n\n {2}planner recap +.*\n {2}planner task list /);
		assert.doesNotMatch(out, /task close/);
	}
	const all = /planner task close .* \(agent\)/;
	assert.match((await run(['planner', '--help', '--agent'])).out, all);
	assert.match((await run(['planner', 'task'], { HOME: tempDir(), CLAUDECODE: '1' })).out, all);
	assert.match((await run(['guardrails'], machineWith('guardrails'))).out, /No command here is for a person\./);
});

test('the help of a command has its usage, with its Module off too', async () => {
	const { code, out } = await run(['herdr', 'board', '--help']);
	assert.equal(code, 0);
	assert.match(out, /^kalfa herdr board · .*\n\nUsage: {3}kalfa herdr board \[--clean/);
	assert.match((await run(['board', '--help'])).out, /^kalfa herdr board · /, 'by its old name');
	assert.match((await run(['task', '--help'])).out, /^kalfa task is gone\. Its commands now:\n {2}kalfa planner task list\n/);
	assert.match((await run(['sync', '--help'])).out, /^kalfa sync · /, 'of the Module, not of the old command');
});

test('a command of a Module that is off is refused with the way to turn it on, but for those that say otherwise', async () => {
	const off = { HOME: tempRepo({ '.config/kalfa/config.yaml': 'schema: 1\nmodules-off: [agents, memory, sync]\n' }) };
	const { code, out, err } = await run(['herdr', 'board'], off);
	assert.deepEqual([code, out], [1, '']);
	assert.equal(err, 'kalfa herdr board: the Module herdr is off here\nTurn it on: kalfa setup enable herdr for this machine, or add herdr to modules: in kalfa.yaml');
	for (const { name, module, command } of entries.filter((entry) => entry.module && !entry.module.core && !entry.command.runsOff)) {
		assert.match((await run([...name.split(' '), '--bogus'], off)).err, new RegExp(`^kalfa ${name}: the Module ${module!.name} is off here\n`), command.summary);
	}
	assert.deepEqual(
		entries.filter(({ command }) => command.runsOff).map(({ name }) => name),
		['agents list', 'agents add', 'agents remove', 'meter usage', 'meter reset-wait', 'guardrails pre-push', 'sync now', 'sync init', 'sync add', 'sync machines', 'sync drop', 'sync export', 'sync import', 'sync run', 'sync state', 'sync background'],
	);
	assert.equal((await run(['agents', 'list'])).code, 0);
});

test('a Module is on by the machine settings, by the project file, and by its name that is gone', async () => {
	assert.equal((await run(['agents', 'request', 'list'], machineWith('agents'))).code, 0);
	assert.equal((await run(['agents', 'request', 'list'], machineWith('requests'))).code, 0);
	assert.equal((await run(['agents', 'request', 'list'], undefined, gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [requests]\n' }))).code, 0);
});

test('a wrong name gets the nearest right ones, and never the whole help', async () => {
	const cases: [string[], RegExp][] = [
		[['tsk', 'list'], /^kalfa: there is no Module 'tsk'\nDid you mean: kalfa planner task list/],
		[['planner', 'tsk', 'list'], /^kalfa planner: there is no command 'tsk'\nDid you mean: kalfa planner task list/],
		[['planner', 'task', 'lst'], /^kalfa planner task: there is no command 'lst'\nDid you mean: kalfa planner task list/],
		[['bord'], /^kalfa: there is no Module 'bord'\nDid you mean: kalfa herdr board/],
		[['memory', 'zzzzzz'], /^kalfa memory: there is no command 'zzzzzz'\nSee: kalfa memory --help$/],
		[['task'], /^kalfa task is gone\. Its commands now:\n {2}kalfa planner task list\n/],
		[['memory', 'inbox'], /^kalfa memory: the inbox is gone \(ADR 0003\)/],
	];
	for (const [args, says] of cases) {
		const { code, out, err } = await run(args);
		assert.deepEqual([code, out], [2, ''], args.join(' '));
		assert.match(err, says);
		assert.ok(err.split('\n').length < 10, err);
	}
});

test('an old name says the new one after the error, since a program takes the first line as the reason', async () => {
	const { code, err } = await run(['task', 'list']);
	assert.equal(code, 1);
	assert.equal(err, 'kalfa task: not in a git repository\nkalfa task list is now kalfa planner task list');
	assert.equal((await run(['task', 'list', '--json'])).err, 'kalfa task: not in a git repository');
	assert.doesNotMatch((await run(['hook', 'claude'])).err, /is now/, 'nobody reads what a program gets');
	assert.doesNotMatch((await run(['planner', 'task', 'list'])).err, /is now/);
});

test('each use of an old name is counted by name and day, and kalfa setup doctor lists the last days', async () => {
	const env = { HOME: tempDir() };
	const cwd = tempDir();
	await run(['task', 'list', '--json'], env, cwd);
	await run(['task', 'list'], env, cwd);
	await run(['planner', 'task', 'list'], env, cwd);
	assert.deepEqual(oldNamesUsed(env).map(({ name, count }) => [name, count]), [['task list', 2]]);
	assert.match(factLines((await run(['setup', 'doctor'], env, cwd)).out), /\nold command names: 1 in use in the last 14 days.*\n {2}kalfa task list: 2 times, last on \d{4}-\d\d-\d\d\n/);
	assert.doesNotMatch((await run(['setup', 'doctor'], undefined, cwd)).out, /old command names/);
});

test('an uninstall by its old name leaves no count behind', async () => {
	const env = { HOME: tempDir() };
	assert.equal((await run(['uninstall'], env)).code, 0);
	assert.equal(existsSync(join(env.HOME, '.cache', 'kalfa')), false);
});

test('a use older than 14 days is neither shown nor kept, and a count that cannot be written stops nothing', () => {
	const env = { HOME: tempDir() };
	const day = (n: number) => new Date(2026, 5, n, 12);
	countOldName(env, 'board', day(1));
	countOldName(env, 'recap', day(2));
	assert.deepEqual(oldNamesUsed(env, day(15)), [{ name: 'recap', count: 1, last: '2026-06-02' }]);
	countOldName(env, 'recap', day(15));
	assert.deepEqual(readdirSync(join(env.HOME, '.cache', 'kalfa', 'old-names')), ['2026-06-02', '2026-06-15']);
	const blocked = { HOME: tempDir() };
	mkdirSync(join(blocked.HOME, '.cache'));
	writeFileSync(join(blocked.HOME, '.cache', 'kalfa'), 'a file in its place');
	countOldName(blocked, 'board');
	assert.deepEqual(oldNamesUsed(blocked), []);
});
