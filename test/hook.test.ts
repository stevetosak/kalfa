import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { hookCommand } from '../src/cli/commands/hook.ts';
import { fakeAdapter, registry } from './fakes.ts';
import { captureIo, gitRepo, tempDir } from './helpers.ts';

const core = { name: 'core', handlers: { 'session.start': () => ({ context: 'core report' }) } };
const guard = { name: 'guardrails', handlers: { 'command.before': () => ({ block: 'no push' }) } };
const hook = hookCommand(new Map([['fake', fakeAdapter]]), registry(core, guard));

async function run(args: string[], payload: unknown, cwd = tempDir(), home = tempDir()) {
	const io = captureIo(cwd, { HOME: home }, typeof payload === 'string' ? payload : JSON.stringify(payload));
	const code = await hook.run(args, io);
	return { code, stdout: io.stdout, stderr: io.stderr.join('\n'), result: io.stdout[0] ? JSON.parse(io.stdout[0]) : undefined };
}

test('own errors exit 1, never 2', async () => {
	assert.equal((await run(['nope', 'session.start'], {})).code, 1);
	assert.match((await run(['fake', 'session.begin'], {})).stderr, /not a Core event/);
	assert.match((await run(['fake', 'session.start'], 'not json')).stderr, /payload is not JSON/);
	assert.match((await run(['fake'], {})).stderr, /usage: kalfa setup hook/);
});

test('a payload that is not the event exits 0 with no output', async () => {
	assert.deepEqual(await run(['fake', 'command.before'], { skip: true, cwd: '/' }), { code: 0, stdout: [], stderr: '', result: undefined });
});

test("the Adapter renders the merged result and sets the exit code", async () => {
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [guardrails]\n' });
	const out = await run(['fake', 'command.before'], { cwd: root, command: 'git push' });
	assert.equal(out.code, 2);
	assert.deepEqual(out.result.block, ['no push']);
});

test('what background context gave is taken away after the output is written, not before', async () => {
	const root = gitRepo({});
	const seen: string[] = [];
	const io = captureIo(root, { HOME: tempDir() }, JSON.stringify({ cwd: root, prompt: 'hi' }));
	const background = { name: 'core', handlers: { 'prompt.submit': () => ({ background: () => ({ context: 'late', given: () => seen.push(`given after ${io.stdout.length} output`) }) }) } };
	assert.equal(await hookCommand(new Map([['fake', fakeAdapter]]), registry(background)).run(['fake', 'prompt.submit'], io), 0);
	assert.deepEqual(JSON.parse(io.stdout[0]!).context, ['late']);
	assert.deepEqual(seen, ['given after 1 output']);
});

test('a broken kalfa.yaml gives a notice and the Core still runs', async () => {
	const root = gitRepo({ 'kalfa.yaml': 'schema: 7\n' });
	const out = await run(['fake', 'session.start'], { cwd: root });
	assert.deepEqual(out.result.context, ['core report']);
	assert.match(out.result.notice[0], /schema 7 is newer/);
});

test('session.start writes the event table when .kalfa/ is ignored', async () => {
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [guardrails]\n', '.gitignore': '.kalfa/\n' });
	const out = await run(['fake', 'session.start'], { cwd: root });
	assert.deepEqual(out.result.notice, []);
	assert.equal(readFileSync(join(root, '.kalfa', 'events'), 'utf8'), 'session.start\ncommand.before\n');
});

test('session.start does not write the table into a .kalfa/ git would commit', async () => {
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\n' });
	const out = await run(['fake', 'session.start'], { cwd: root });
	assert.match(out.result.notice[0], /git does not ignore it/);
	assert.equal(existsSync(join(root, '.kalfa')), false);
});

function machineHome(modules: string): string {
	const home = tempDir();
	mkdirSync(join(home, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(home, '.config', 'kalfa', 'config.yaml'), `schema: 1\nmodules: ${modules}\n`);
	return home;
}

test('a machine Module runs in a repository without kalfa.yaml, and outside one', async () => {
	const home = machineHome('[guardrails]');
	assert.equal((await run(['fake', 'command.before'], { cwd: gitRepo() }, undefined, home)).code, 2);
	assert.equal((await run(['fake', 'command.before'], { cwd: '/' }, undefined, home)).code, 2);
});

test('session.start writes the machine table; another event rewrites it only when it is stale', async () => {
	const home = machineHome('[guardrails]');
	const table = join(home, '.cache', 'kalfa', 'events');
	const config = join(home, '.config', 'kalfa', 'config.yaml');
	utimesSync(config, new Date(2010, 0), new Date(2010, 0));
	await run(['fake', 'session.start'], { cwd: '/' }, undefined, home);
	assert.equal(readFileSync(table, 'utf8'), 'session.start\ncommand.before\n');
	writeFileSync(table, 'old\n');
	await run(['fake', 'command.before'], { cwd: '/' }, undefined, home);
	assert.equal(readFileSync(table, 'utf8'), 'old\n', 'fresh: kept');
	utimesSync(table, new Date(2000, 0), new Date(2000, 0));
	await run(['fake', 'command.before'], { cwd: '/' }, undefined, home);
	assert.equal(readFileSync(table, 'utf8'), 'session.start\ncommand.before\n', 'stale: written again');
	// bash 3.2 sees no difference within a second, so the shim would start Node on every event if Node took this table for fresh.
	writeFileSync(table, 'old\n');
	utimesSync(config, 1_000_000.2, 1_000_000.2);
	utimesSync(table, 1_000_000.7, 1_000_000.7);
	await run(['fake', 'command.before'], { cwd: '/' }, undefined, home);
	assert.equal(readFileSync(table, 'utf8'), 'session.start\ncommand.before\n', 'newer within the same second: written again');
});

test('the project table holds the machine\'s Modules too, and a machine with no settings has a table too, since some Modules are on by default', async () => {
	const home = machineHome('[guardrails]');
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\n', '.gitignore': '.kalfa/\n' });
	await run(['fake', 'session.start'], { cwd: root }, undefined, home);
	assert.equal(readFileSync(join(root, '.kalfa', 'events'), 'utf8'), 'session.start\ncommand.before\n');
	const bare = tempDir();
	await run(['fake', 'session.start'], { cwd: '/' }, undefined, bare);
	assert.equal(existsSync(join(bare, '.cache', 'kalfa', 'events')), true);
});
