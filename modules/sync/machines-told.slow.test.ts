// What a session start, `kalfa setup doctor` and `kalfa sync machines` say of the
// Operator's other machines (ADR 0004): the last sync of each, what is in work
// there, who has a Task, and the Tasks that closed there since the last session
// here. Nothing of it asks the remote, and a machine that knows no other one
// says nothing.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import type { HostAgentSession } from '../../src/core/agent-host.ts';
import { sessionHere } from '../../src/core/host-session.ts';
import { writeLine } from '../../src/core/line-of-work.ts';
import { markWork } from '../../src/core/own-task.ts';
import { type TaskHeader, taskIdOf } from '../../src/core/task-record.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { captureIo, gitRepo, tempDir } from '../../test/helpers.ts';
import { fakeHost, named } from '../../test/request-fixtures.ts';
import { gets } from '../../test/shim-fixtures.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { sendMachine } from './machine-ref.ts';
import { openPromptNote } from './machines.ts';
import { git, KEY, type Machine, twoMachines } from './sync-fixtures.ts';
import { noteState } from './sync-folder.ts';

// The session host of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), "#!/bin/sh\ncase \"$*\" in *project*) echo '{\"projects\":[]}' ;; *) echo '[]' ;; esac\n", { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

function checkout(key = KEY): string {
	const dir = gitRepo({ 'a.txt': 'a\n', '.gitignore': '.kalfa/\n' });
	git(dir, 'add', 'a.txt', '.gitignore');
	git(dir, 'commit', '-q', '-m', 'first');
	git(dir, 'branch', '-M', 'main');
	git(dir, 'remote', 'add', 'origin', `git@github.com:${key.slice('github.com/'.length)}.git`);
	return dir;
}

async function kalfa({ env }: Machine, cwd: string, args: string[], { stdin = '', session = {} }: { stdin?: string; session?: NodeJS.ProcessEnv } = {}) {
	const io = captureIo(cwd, { ...env, ...session }, stdin);
	const code = await main(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

/** The context of a session that starts in `cwd`, after the machine took in what is new. */
async function start(machine: Machine, cwd: string, { source = 'startup', session = {} }: { source?: string; session?: NodeJS.ProcessEnv } = {}): Promise<string> {
	noteState(machine.home, { tried: new Date(Date.now() - 3 * 60_000).toISOString() });
	const stdin = JSON.stringify({ session_id: 's', transcript_path: join(cwd, 'none.jsonl'), cwd, hook_event_name: 'SessionStart', source });
	const { code, out, err } = await kalfa(machine, cwd, ['setup', 'hook', 'claude', 'session.start'], { stdin, session });
	assert.deepEqual([code, err], [0, '']);
	return JSON.parse(out).hookSpecificOutput.additionalContext;
}

/** A Task in the record as a command leaves it. */
function task({ env }: Machine, root: string, id: string, more: Partial<TaskHeader> = {}): void {
	const sections = more.status === 'closed' ? { close: new Map([['Done when', 'holds — shown']]) } : {};
	putRecord(root, { id, header: { schema: 1, goal: `The goal of ${id}`, status: 'open', started: '2026-12-14', ...more }, sections: [], ...sections }, env);
}

/** What the end of a turn does, with these sessions in the host. */
async function says(machine: Machine, sessions: HostAgentSession[] = []): Promise<void> {
	await machine.synced();
	const { outcome, reason } = await sendMachine(machine.env, { hostOf: () => fakeHost(sessions).host, branchSent: true });
	assert.equal(outcome, 'sent', reason);
}

const role = (name: string): NodeJS.ProcessEnv => ({ KALFA_AGENT: 'app', KALFA_AGENT_ROLE: name });
const aboutOthers = (text: string) => text.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('Machine ') || line.startsWith('The remote has something'));

test('a session start and doctor name each other machine with its last sync and its work; alone on the remote they name none', async () => {
	const { one, two } = await twoMachines();
	const [there, here] = [checkout(), checkout()];
	assert.deepEqual(aboutOthers(await start(two, here)), []);
	assert.deepEqual(aboutOthers((await kalfa(two, here, ['setup', 'doctor'])).out), []);

	task(one, there, 'feat-x');
	writeLine(one.env, sessionHere('booster', 'w1', one.env), { task: 'feat-x', repo: there });
	await says(one, [{ id: 'w1', dir: there, agent: 'app', role: 'worker' }]);
	const line = 'Machine one: last synced this minute; in work: a worker on Task feat-x (app).';
	for (const source of ['startup', 'resume', 'clear']) assert.deepEqual(aboutOthers(await start(two, here, { source })), [line], source);
	assert.deepEqual(aboutOthers(await start(two, here, { source: 'compact' })), [line]);
	assert.deepEqual(aboutOthers(await start(two, checkout('github.com/me/mine'))), [line], 'a Local project may hear of a Shared one');
	assert.deepEqual(aboutOthers((await kalfa(two, here, ['setup', 'doctor'])).out), [line]);
});

test('the Tasks of workers and orchestrators that closed on the other machine are told once, at the next session that the Operator talks to', async () => {
	const { one, two } = await twoMachines();
	const [there, here] = [checkout(), checkout()];
	one.write({ 'agents.yaml': `schema: 1\nagents:\n  app:\n    store: ${KEY}\n` });
	await one.synced();
	await start(two, here);
	const closed = { status: 'closed', closed: '2026-12-14' } as const;
	task(one, there, 'feat-done', { ...closed, starter: named('m1') });
	task(one, there, 'many-parts', { ...closed, starter: named('m1'), session: named('o1'), parts: [] });
	task(one, there, 'by-hand', closed);
	task(one, there, 'still-open', { starter: named('m1') });
	task(two, here, 'closed-here', { ...closed, starter: named('m2', 'two') });
	await says(one);

	const news = (text: string) => text.split('\n').filter((line) => / \(Done when holds\): /.test(line));
	for (const name of ['worker', 'request', 'orchestrator']) assert.deepEqual(news(await start(two, here, { session: role(name) })), [], `not told to a session with the role ${name}, nor used up by it`);
	const told = await start(two, here, { session: role('main') });
	assert.deepEqual(news(told), ['- feat-done on one (Done when holds): The goal of feat-done', '- many-parts on one (Done when holds): The goal of many-parts']);
	assert.match(told, /^Closed on another machine since the last session here \(kalfa planner task show --handoff --task <id>\):$/m);
	assert.deepEqual(news(await start(two, here)), [], 'once');

	task(one, there, 'feat-done', { ...closed, starter: named('m1'), goal: 'Another word in a Task that was closed' });
	for (const id of ['a', 'b', 'c', 'd']) task(one, there, id, { ...closed, thread: 'a-thread', starter: named('m1') });
	await says(one);
	const later = await start(two, here);
	assert.equal(news(later).length, 3);
	assert.match(later, /^- … and 1 more$/m);
	assert.doesNotMatch(later, /Another word/);
});

test('an open Task that a session on the other machine has says so at the session start and in its Handoff, with how it goes on here', async () => {
	const { one, two } = await twoMachines();
	const [there, here] = [checkout(), checkout()];
	task(one, there, 'feat-x', { branch: 'feat/x', starter: named('m1') });
	task(one, there, 'many-parts', { starter: named('m1'), session: named('o1'), parts: [] });
	task(two, here, 'feat-mine', { branch: 'feat/mine', starter: named('m2', 'two') });
	await says(one);
	const own = 'Held on one, another machine: booster session m1 there started it and gets its result';
	const report = await start(two, here);
	assert.ok(report.includes(`- feat-x: The goal of feat-x\n  ${own}\n`), report);
	assert.ok(report.includes('- many-parts: The goal of many-parts\n  Held on one, another machine: booster session o1 there works on it'), report);
	assert.match(report, /- feat-mine: The goal of feat-mine\n {2}Not here: /);
	assert.equal(report.split('goes on here only when the Operator says so').length, 2, 'the way once for all of them');

	git(here, 'checkout', '-q', '-b', 'feat/x');
	assert.ok((await start(two, here)).includes(`- feat-x: The goal of feat-x (0 Section(s))\n  ${own}\n`));
	for (const text of [await start(two, here, { source: 'compact' }), (await kalfa(two, here, ['planner', 'task', 'show', '--handoff', '--task', 'feat-x'])).out]) assert.ok(text.includes(`\n${own}. A task that is`.replace('A task', 'A Task')), text);
	assert.doesNotMatch(await start(one, there), /Held on|goes on here only/, 'and nothing there');
});

test('a Task that went on elsewhere stays there when the orchestrator that had it here still writes to it', async () => {
	const { one, two } = await twoMachines();
	const there = checkout();
	const session = { BOOSTER_SESSION_ID: 'o1', BOOSTER_SOCKET: '/run/booster.sock', KALFA_AGENT_ROLE: 'orchestrator' };
	const env = { ...one.env, ...session };
	const inRecord = () => readRecord(there, 'many-parts', env)!.header.session;
	task(one, there, 'many-parts', { starter: named('m1'), parts: [] });
	markWork(env, there, 'many-parts');
	assert.deepEqual(inRecord(), named('o1'));
	task(one, there, 'many-parts', { starter: named('m2', two.name), session: named('o2', two.name), parts: [] });
	markWork(env, there, 'many-parts');
	assert.deepEqual(inRecord(), named('o2', 'two'));
	assert.match(await start(one, there, { source: 'compact', session }), /Held on two, another machine: booster session o2 there works on it\. A Task that is held on another machine goes on here only when the Operator says so/);
});

test('kalfa sync machines names the machines, the one in use and the work on each, also as JSON, and asks no remote', async () => {
	const { one, two, bare } = await twoMachines();
	const [there, here] = [checkout(), checkout()];
	assert.match((await kalfa(two, here, ['sync', 'machines'])).out, /^Machines · 1 · two is in use\n\nin use +two +this machine; it has not synced to its end yet; no prompt typed here yet\n +in work +[^\n]*$/);
	for (const id of ['a', 'b', 'c', 'd', 'e']) {
		task(one, there, taskIdOf(`feat/${id}`));
		writeLine(one.env, sessionHere('booster', `w-${id}`, one.env), { task: `feat-${id}`, repo: there });
	}
	openPromptNote(one.home);
	gets(one.env, 'hello');
	await says(one, ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id: `w-${id}`, dir: there, agent: 'app', role: 'worker' })));
	await two.synced();
	git(join(bare, '..'), 'clone', '-q', '--bare', bare, `${bare}.kept`);
	writeFileSync(join(bare, 'HEAD'), 'no repository any more');

	const { out } = await kalfa(two, here, ['sync', 'machines']);
	assert.match(out, /^Machines · 2 · one is in use\n\nidle +two +this machine; last synced this minute; /);
	assert.match(out, /\nin use +one +last synced this minute; [^\n]*(?:\n +in work +a worker on Task feat-[a-e] \(app\)){5}$/, 'all of them, which a session start cuts');
	assert.match(aboutOthers(await start(two, here))[0]!, /feat-d \(app\) and 1 more\.$/);
	const json = JSON.parse((await kalfa(two, here, ['sync', 'machines', '--json'])).out);
	assert.deepEqual([json.syncs, json.problems], [true, []]);
	assert.deepEqual(json.machines.map((m: Record<string, unknown>) => [m.name, m.here, m['in-use'], typeof m.synced, typeof m.prompt]), [['two', true, false, 'string', 'undefined'], ['one', false, true, 'string', 'string']]);
	assert.deepEqual(json.machines[1].sessions[0], { role: 'worker', host: 'booster', id: 'w-a', project: KEY, task: 'feat-a' });
	gets(two.env, 'now here');
	assert.match((await kalfa(two, here, ['sync', 'machines'])).out, /^Machines · 2 · two is in use\n\nin use +two +[^\n]*you typed here this minute/);
});

test('kalfa sync forget shows what it takes away and does it with --yes; a machine with the name of another one is told what to do', async () => {
	const { one, two } = await twoMachines();
	const here = checkout();
	await says(one);
	await two.synced();
	const shown = (await kalfa(two, here, ['sync', 'forget', 'one'])).out;
	assert.match(shown, /^Machine one: last synced this minute; .*\nNothing was changed\. kalfa sync forget one --yes takes/);
	assert.equal(aboutOthers(await start(two, here)).length, 1);
	assert.equal((await kalfa(two, here, ['sync', 'forget', 'one', '--yes'])).out, 'What one said of itself is off the remote');
	assert.deepEqual(aboutOthers(await start(two, here)), []);
	assert.equal((await kalfa(two, here, ['sync', 'forget', 'One!'])).code, 2);

	await says(one);
	const config = join(two.env.HOME!, '.config', 'kalfa', 'config.yaml');
	writeFileSync(config, readFileSync(config, 'utf8').replace('machine: two', 'machine: one'));
	await two.synced();
	const told = /^The remote has something under the name of this machine, one, that this machine did not write: .* Two machines need two names: machine: in the settings of one of them\. .*kalfa sync forget one --yes$/;
	assert.match(aboutOthers(await start(two, here)).join('\n'), told);
	assert.match(aboutOthers((await kalfa(two, here, ['setup', 'doctor'])).out).join('\n'), told);
	assert.equal(JSON.parse((await kalfa(two, here, ['sync', 'machines', '--json'])).out).problems.length, 1);
});

test('without a sync list the command names this machine alone, in use, and no start or doctor says a word of another', async () => {
	const { one } = await twoMachines();
	writeFileSync(join(one.env.HOME!, '.config', 'kalfa', 'config.yaml'), 'schema: 1\nmachine: one\nmodules: []\n');
	const there = checkout();
	task(one, there, 'feat-x', { starter: named('m2', 'two') });
	assert.match((await kalfa(one, there, ['sync', 'machines'])).out, /^Machine one, this one, does not sync, so it knows no other one and is the one in use/);
	assert.deepEqual(JSON.parse((await kalfa(one, there, ['sync', 'machines', '--json'])).out), { schema: 2, syncs: false, machines: [{ name: 'one', here: true, 'in-use': true }], problems: [] });
	const stdin = JSON.stringify({ session_id: 's', transcript_path: join(there, 'none.jsonl'), cwd: there, hook_event_name: 'SessionStart', source: 'startup' });
	assert.doesNotMatch((await kalfa(one, there, ['setup', 'hook', 'claude', 'session.start'], { stdin })).out, /Held on|Machine /);
	assert.match((await kalfa(one, there, ['sync', 'forget', 'two'])).err, /this machine does not sync, so it knows no other one/);
});
