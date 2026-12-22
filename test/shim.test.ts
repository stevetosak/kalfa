// The fast-path shim decides without Node. KALFA_NODE points at a stub that
// records the call, so the test sees whether Node would have started.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { agentsModule } from '../modules/agents/handlers.ts';
import { isAgentPrompt } from '../src/core/agent-host.ts';
import { continuePrompt } from '../src/core/continue-word.ts';
import { writeMachineEventTable } from '../src/core/fast-path.ts';
import { UNTYPED_PROMPT } from '../src/core/typed-prompt.ts';
import { leaveResult, promptOfResult } from '../src/core/waiting-results.ts';
import { pathOf, tempDir, tempRepo } from './helpers.ts';
import { shimIn } from './shim-fixtures.ts';

const bin = tempDir();
const shim = shimIn(bin, ['session.start']);
const stub = join(bin, 'node-stub');
writeFileSync(stub, '#!/usr/bin/env bash\necho "ran $*"; cat\n');
chmodSync(stub, 0o755);
// The fake Adapter's probe: `size` prints the first number of the payload, `session` its session_id.
mkdirSync(join(bin, 'adapters', 'fake'), { recursive: true });
writeFileSync(
	join(bin, 'adapters', 'fake', 'context-probe'),
	'#!/usr/bin/env bash\ninput=$(cat)\nif [[ $1 == session ]]; then grep -o \'"session_id":"[^"]*"\' <<< "$input" | cut -d\'"\' -f4; else grep -o "[0-9]*" <<< "$input" | head -n 1; fi\n',
);
chmodSync(join(bin, 'adapters', 'fake', 'context-probe'), 0o755);

// No machine settings unless a test makes them: the Operator's own must not leak in, nor the session the tests run in.
const machine = { XDG_CONFIG_HOME: join(tempDir(), 'config'), XDG_CACHE_HOME: join(tempDir(), 'cache'), XDG_DATA_HOME: join(tempDir(), 'data') };
// The machine table that the first event of a machine makes, for no event.
mkdirSync(join(machine.XDG_CACHE_HOME, 'kalfa'), { recursive: true });
writeFileSync(join(machine.XDG_CACHE_HOME, 'kalfa', 'events'), '');
const noSession = { BOOSTER_SESSION_ID: undefined, KALFA_AGENT: undefined, KALFA_AGENT_ROLE: undefined };
const env = { ...process.env, ...noSession, ...machine, KALFA_NODE: stub };

function shimRuns(cwd: string, event: string, extra: NodeJS.ProcessEnv = {}): boolean {
	const out = execFileSync('bash', [shim, 'fake', event], { cwd, input: '{"x":1}', env: { ...env, ...extra } }).toString();
	if (out) assert.equal(out, `ran ${join(bin, 'kalfa.mjs')} setup hook fake ${event}\n{"x":1}`);
	return out !== '';
}

test('a Core event always starts Node', () => {
	assert.equal(shimRuns(tempDir(), 'session.start'), true);
});

test('Node starts once, also for a Core event where the event table would start it too', () => {
	const root = tempRepo({ 'kalfa.yaml': 'schema: 1\n' });
	assert.equal(shimRuns(root, 'session.start'), true);
});

test('outside a repository, or without kalfa.yaml, the machine table decides, also with no machine settings, since some Modules are on by default', () => {
	const cache = { XDG_CACHE_HOME: join(tempDir(), 'cache') };
	assert.equal(shimRuns(tempDir(), 'command.before', cache), true, 'Node starts once and writes the table');
	mkdirSync(join(cache.XDG_CACHE_HOME, 'kalfa'), { recursive: true });
	writeFileSync(join(cache.XDG_CACHE_HOME, 'kalfa', 'events'), 'prompt.submit\n');
	for (const dir of [tempDir(), tempRepo()]) {
		assert.equal(shimRuns(dir, 'command.before', cache), false);
		assert.equal(shimRuns(dir, 'prompt.submit', cache), true);
	}
});

test('with kalfa.yaml and no event table, Node starts', () => {
	const root = tempRepo({ 'kalfa.yaml': 'schema: 1\n', 'src/.keep': '' });
	assert.equal(shimRuns(join(root, 'src'), 'command.before'), true);
});

test('the event table decides, unless kalfa.yaml is newer', () => {
	const root = tempRepo({ 'kalfa.yaml': 'schema: 1\n' });
	mkdirSync(join(root, '.kalfa'));
	writeFileSync(join(root, '.kalfa', 'events'), 'command.before\n');
	utimesSync(join(root, 'kalfa.yaml'), new Date(2000, 0), new Date(2000, 0));
	assert.equal(shimRuns(root, 'command.before'), true);
	assert.equal(shimRuns(root, 'tool.after'), false);
	utimesSync(join(root, 'kalfa.yaml'), new Date(), new Date(Date.now() + 60_000));
	assert.equal(shimRuns(root, 'tool.after'), true);
});

test('a filtered event starts Node only when the payload matches the filter', () => {
	const root = tempRepo({ 'kalfa.yaml': 'schema: 1\n' });
	mkdirSync(join(root, '.kalfa'));
	writeFileSync(join(root, '.kalfa', 'events'), 'session.start\ncommand.before\t(git[[:space:]]+push)|(gh[[:space:]]+pr)\n');
	utimesSync(join(root, 'kalfa.yaml'), new Date(2000, 0), new Date(2000, 0));
	const runs = (input: string) => execFileSync('bash', [shim, 'fake', 'command.before'], { cwd: root, input, env }).toString() !== '';
	assert.equal(runs('{"command":"git push origin x"}'), true);
	assert.equal(runs('{"command":"gh  pr create"}'), true);
	assert.equal(runs('{"command":"git status"}'), false);
	assert.equal(shimRuns(root, 'tool.after'), false, 'an event the table does not list');
});

test('an event with a context size starts Node from that size, as the Adapter probe reads it', () => {
	const root = tempRepo({ 'kalfa.yaml': 'schema: 1\n' });
	mkdirSync(join(root, '.kalfa'));
	writeFileSync(join(root, '.kalfa', 'events'), 'prompt.submit\t"/meter"\t100000\ntool.after\t\t100000\n');
	utimesSync(join(root, 'kalfa.yaml'), new Date(2000, 0), new Date(2000, 0));
	const runs = (event: string, input: string) => execFileSync('bash', [shim, 'fake', event], { cwd: root, input, env }).toString() !== '';
	assert.equal(runs('tool.after', '{"size":99999}'), false);
	assert.equal(runs('tool.after', '{"size":100000}'), true);
	assert.equal(runs('tool.after', '{"no":"size"}'), true, 'the probe cannot tell: Node decides');
	assert.equal(runs('prompt.submit', '{"prompt":"/meter","size":5}'), true, 'the filter alone is enough');
	assert.equal(runs('prompt.submit', '{"prompt":"hi","size":5}'), false);
});

function machineSettings(table?: string): NodeJS.ProcessEnv {
	const dirs = { XDG_CONFIG_HOME: join(tempDir(), 'config'), XDG_CACHE_HOME: join(tempDir(), 'cache') };
	mkdirSync(join(dirs.XDG_CONFIG_HOME, 'kalfa'), { recursive: true });
	writeFileSync(join(dirs.XDG_CONFIG_HOME, 'kalfa', 'config.yaml'), 'schema: 1\nmodules: [guardrails]\n');
	utimesSync(join(dirs.XDG_CONFIG_HOME, 'kalfa', 'config.yaml'), new Date(2000, 0), new Date(2000, 0));
	if (table !== undefined) {
		mkdirSync(join(dirs.XDG_CACHE_HOME, 'kalfa'), { recursive: true });
		writeFileSync(join(dirs.XDG_CACHE_HOME, 'kalfa', 'events'), table);
	}
	return dirs;
}

test("the session's wake marker starts Node for its event, in a repository with or without kalfa.yaml", () => {
	for (const root of [tempRepo({ 'kalfa.yaml': 'schema: 1\n' }), tempRepo()]) {
		mkdirSync(join(root, '.kalfa', 'wake'), { recursive: true });
		writeFileSync(join(root, '.kalfa', 'events'), '');
		if (existsSync(join(root, 'kalfa.yaml'))) utimesSync(join(root, 'kalfa.yaml'), new Date(2000, 0), new Date(2000, 0));
		const runs = (event: string, session?: string) =>
			execFileSync('bash', [shim, 'fake', event], { cwd: root, input: session ? `{"session_id":"${session}"}` : '{"x":"none"}', env }).toString() !== '';
		assert.equal(runs('prompt.submit', 's-1'), false);
		writeFileSync(join(root, '.kalfa', 'wake', 'prompt.submit.s-1'), '{}\n');
		assert.equal(runs('prompt.submit', 's-1'), true);
		assert.equal(runs('prompt.submit', 's-2'), false, "another session's wake");
		assert.equal(runs('prompt.submit'), true, 'the probe cannot tell the session: any marker for the event');
		assert.equal(runs('tool.after', 's-1'), false, 'the wake is for its own event only');
	}
});

test('a wake without a session id starts Node only when the probe cannot tell the session; an odd session id is a safe name', () => {
	const root = tempRepo();
	mkdirSync(join(root, '.kalfa', 'wake'), { recursive: true });
	const runs = (input: string) => execFileSync('bash', [shim, 'fake', 'prompt.submit'], { cwd: root, input, env }).toString() !== '';
	writeFileSync(join(root, '.kalfa', 'wake', 'prompt.submit'), '{}\n');
	assert.equal(runs('{"session_id":"s-2"}'), false);
	assert.equal(runs('{"x":"none"}'), true);
	writeFileSync(join(root, '.kalfa', 'wake', 'prompt.submit.a_b_c'), '{}\n');
	assert.equal(runs('{"session_id":"a/b c"}'), true, 'the same change as sessionTag');
});

test('a prompt starts Node while a result waits for its booster session, or for the Agent of its main session, and for no other', () => {
	const dirs = machineSettings('session.start\n');
	const leave = (agent: string, id?: string) => leaveResult(dirs, { agent, ...(id && { session: { host: 'booster' as const, id } }), text: 'x' });
	const session = (id: string, agent?: string, role?: string) => ({ ...dirs, BOOSTER_SESSION_ID: id, KALFA_AGENT: agent, KALFA_AGENT_ROLE: role });
	const root = tempRepo();
	assert.equal(shimRuns(root, 'prompt.submit', session('s1', 'infra', 'main')), false, 'no result on this machine yet');

	leave('infra', 's1');
	assert.equal(shimRuns(root, 'prompt.submit', session('s1')), true);
	assert.equal(shimRuns(tempDir(), 'prompt.submit', session('s1')), true, 'also outside a repository');
	assert.equal(shimRuns(root, 'prompt.submit', session('s1', 'infra', 'worker')), true, 'a result that names the session, whatever its role');
	assert.equal(shimRuns(root, 'tool.after', session('s1')), false, 'a prompt alone brings a result');
	assert.equal(shimRuns(root, 'prompt.submit', session('s')), false, 'the whole id counts');
	assert.equal(shimRuns(root, 'prompt.submit', session('s2')), false);
	assert.equal(shimRuns(root, 'prompt.submit', dirs), false, 'outside booster');
	assert.equal(shimRuns(root, 'prompt.submit', session('s2', 'infra', 'main')), true, 'Node finds out whether s1 lives');
	assert.equal(shimRuns(root, 'prompt.submit', session('s2', 'infra', 'request')), false);
	assert.equal(shimRuns(root, 'prompt.submit', session('s2', 'infra')), false);
	assert.equal(shimRuns(root, 'prompt.submit', session('s2', 'inf', 'main')), false, 'the whole name counts');
	assert.equal(shimRuns(root, 'prompt.submit', session('s2', '', 'main')), false);

	leave('work');
	assert.equal(shimRuns(root, 'prompt.submit', session('s3', 'work', 'main')), true, 'a result that names no session');
	leave('work', 'a/b c');
	assert.equal(shimRuns(root, 'prompt.submit', session('a/b c')), true, 'the same change as hostTag');
});

test('a prompt that names a result starts Node also when the result is gone, so the late one can be stopped; no other prompt does', () => {
	const dirs = machineSettings();
	writeMachineEventTable(dirs, [agentsModule]);
	const root = tempRepo();
	const runs = (prompt: string) =>
		execFileSync('bash', [shim, 'fake', 'prompt.submit'], { cwd: root, input: JSON.stringify({ session_id: 's', prompt }), env: { ...env, ...dirs, BOOSTER_SESSION_ID: 's1' } }).toString() !== '';
	for (const kind of ['worker', 'orchestrator', 'request']) assert.equal(runs(promptOfResult(kind, '1a2b3c4d', 'Task x closed, Done when holds: "y".')), true, kind);
	for (const other of ['What is open?', 'kalfa worker result: Task x closed (Done when holds): y.', 'kalfa request a-database: Agent infra answered "x".', 'What does kalfa worker result 1a2b3c4d: mean?'])
		assert.equal(runs(other), false, other);
});

test('with machine settings, the machine table decides outside a kalfa project', () => {
	const dirs = machineSettings('command.before\n');
	assert.equal(shimRuns(tempDir(), 'command.before', dirs), true);
	assert.equal(shimRuns(tempRepo(), 'command.before', dirs), true);
	assert.equal(shimRuns(tempRepo(), 'tool.after', dirs), false);
});

test('a missing machine table, or one older than the machine settings, starts Node', () => {
	assert.equal(shimRuns(tempDir(), 'tool.after', machineSettings()), true);
	const dirs = machineSettings('command.before\n');
	utimesSync(join(dirs.XDG_CONFIG_HOME!, 'kalfa', 'config.yaml'), new Date(), new Date(Date.now() + 60_000));
	assert.equal(shimRuns(tempDir(), 'tool.after', dirs), true);
});

test('a project table older than the machine settings starts Node', () => {
	const dirs = machineSettings('');
	const root = tempRepo({ 'kalfa.yaml': 'schema: 1\n' });
	mkdirSync(join(root, '.kalfa'));
	writeFileSync(join(root, '.kalfa', 'events'), '');
	utimesSync(join(root, 'kalfa.yaml'), new Date(2000, 0), new Date(2000, 0));
	assert.equal(shimRuns(root, 'tool.after', dirs), false);
	utimesSync(join(dirs.XDG_CONFIG_HOME!, 'kalfa', 'config.yaml'), new Date(), new Date(Date.now() + 60_000));
	assert.equal(shimRuns(root, 'tool.after', dirs), true);
});

test('with the PATH of an app, which has no Node, the shim runs the one kalfa setup install recorded', () => {
	const dirs = machineSettings('');
	writeFileSync(join(dirs.XDG_CONFIG_HOME!, 'kalfa', 'node'), `${stub}\n`);
	const bare = { ...dirs, PATH: pathOf('bash', 'cat', 'readlink'), KALFA_NODE: undefined };
	assert.equal(shimRuns(tempDir(), 'session.start', bare), true);
	assert.equal(shimRuns(tempDir(), 'tool.after', bare), false, 'the fast path needs no Node');
});

test("a turn's end starts no Node where no Module waits for it; where one does, Node runs apart with the whole payload, and the hook ends at once and says nothing", async () => {
	const root = tempRepo();
	const ended = join(root, 'ended');
	const slow = join(bin, 'slow-node');
	// What Node would do: it goes on after the hook has ended, in a process group of its own.
	writeFileSync(slow, `#!/usr/bin/env bash\ninput=$(cat)\necho out; echo err >&2\nsleep 1\nprintf '%s\\n' "$*" "$input" "$(( $(ps -o pgid= -p $$) == $$ ))" > '${ended}.part' && mv '${ended}.part' '${ended}'\n`);
	chmodSync(slow, 0o755);
	// With its output in pipes that it holds to the end, as the harness reads them.
	const turnEnds = (dirs: NodeJS.ProcessEnv) => {
		const start = Date.now();
		const { stdout, stderr, status } = spawnSync('bash', [shim, 'fake', 'turn.end'], { cwd: root, input: `{"text":"${'x'.repeat(200_000)}"}`, env: { ...env, ...dirs, KALFA_NODE: slow }, encoding: 'utf8' });
		assert.deepEqual([stdout, stderr, status], ['', '', 0]);
		return Date.now() - start;
	};
	for (const dirs of [{}, machineSettings('section.close\n')]) turnEnds(dirs);
	await new Promise((resolve) => setTimeout(resolve, 1_500));
	assert.ok(!existsSync(ended), 'no Module waits for it');

	const took = turnEnds(machineSettings('turn.end\n'));
	assert.ok(!existsSync(ended) && took < 1_000, `the hook took ${took} ms`);
	for (const end = Date.now() + 10_000; !existsSync(ended) && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 50));
	const [args, input, leads] = readFileSync(ended, 'utf8').split('\n');
	assert.equal(args, `${join(bin, 'kalfa.mjs')} setup hook fake turn.end`);
	assert.equal(input!.length, 200_000 + '{"text":""}'.length);
	assert.equal(leads, '1');
});

/** What a session host types for kalfa, and what the harness gives a session as a prompt. */
const UNTYPED = [
	'kalfa request one-request: Agent app asks this Agent for work',
	'kalfa worker: Agent app gives this session work',
	'kalfa worker result: Task feat-x closed',
	'kalfa orchestrator: Agent app gives this session work',
	'kalfa worker result 0a1b2c3d: Task feat-x closed',
	'kalfa request result 0a1b2c3d: the request ended',
	continuePrompt('feat-x', '/repo/app'),
	'<task-notification>\n<task-id>a1</task-id>',
	'\n  <cross-session-message from="uds:/run/x.sock">hello</cross-session-message>',
	'<agent-message from="a1">done</agent-message>',
];
const TYPED = ['continue', 'c', '/where-was-i', 'say "kalfa worker: x" to it', '"prompt":"kalfa worker: x"', 'kalfa agents worker feat-x is done?', 'kalfa agents request list', '<div> is too wide', 'continue: the other one', 'a\nkalfa worker: b', ''];

test('the prompts that nobody typed are the ones that kalfa or the harness makes', () => {
	const isUntyped = (prompt: string) => new RegExp(UNTYPED_PROMPT.replace('[[:space:]]', '\\s')).test(JSON.stringify({ session_id: 's', cwd: '/repo', prompt }));
	assert.deepEqual(UNTYPED.filter((prompt) => !isUntyped(prompt)), []);
	assert.deepEqual(TYPED.filter(isUntyped), []);
	assert.deepEqual(UNTYPED.slice(0, 6).filter((prompt) => !isAgentPrompt(prompt)), [], 'and each that the host types is one of these');
});

test('where a machine syncs, a prompt that the Operator typed leaves its time in one file, without Node; no other one does, and no file is made elsewhere', () => {
	const note = join(tempDir(), 'kalfa', 'memory-shared.sync', 'typed');
	const dirs = { XDG_DATA_HOME: join(note, '..', '..', '..') };
	const submit = (prompt: string, event = 'prompt.submit') => execFileSync('bash', [shim, 'fake', event], { cwd: tempDir(), input: JSON.stringify({ session_id: 's', prompt }), env: { ...env, ...dirs } }).toString();
	assert.equal(submit('hello'), '');
	assert.ok(!existsSync(note) && !existsSync(join(note, '..')), 'a machine that does not sync gets no file');

	mkdirSync(join(note, '..'), { recursive: true });
	writeFileSync(note, '');
	const isNoted = (prompt: string, event?: string) => {
		utimesSync(note, 0, 0);
		assert.equal(submit(prompt, event), '');
		return Date.now() - statSync(note).mtimeMs < 60_000;
	};
	assert.deepEqual(TYPED.filter((prompt) => !isNoted(prompt)), []);
	assert.deepEqual(UNTYPED.filter((prompt) => isNoted(prompt)), []);
	assert.ok(!isNoted('hello', 'tool.after'), 'nor does another event');

	chmodSync(note, 0o444);
	const run = spawnSync('bash', [shim, 'fake', 'prompt.submit'], { cwd: tempDir(), input: '{"prompt":"hello"}', env: { ...env, ...dirs }, encoding: 'utf8' });
	assert.deepEqual([run.stdout, run.stderr, run.status], ['', '', 0], 'a note that cannot be written is no fault of the prompt');
});
