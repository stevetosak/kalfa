// What each of two machines says of itself on the remote and hears of the other
// (ADR 0004): the ref with the state, the mark of the machine in use, the
// sessions in work, and what goes wrong with them. Nothing of a Local project
// may be in any object that reaches the remote.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import type { HostAgentSession } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { sessionHere } from '../../src/core/host-session.ts';
import { writeLine } from '../../src/core/line-of-work.ts';
import { HOME_FORMAT } from '../../src/core/memory/home-format.ts';
import { gitRepo } from '../../test/helpers.ts';
import { fakeHost } from '../../test/request-fixtures.ts';
import { gets } from '../../test/shim-fixtures.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { sendWaiting } from './background.ts';
import { openThread, writeThread } from '../agents/threads.ts';
import { forgetMachine, type MachineSend, sendMachine } from './machine-ref.ts';
import { KNOWN_MACHINES, lastPrompt, MACHINES, machinesOf, openPromptNote, STATE_FILE, workWords } from './machines.ts';
import { git, KEY, type Machine, overSsh, recordText, refusedRead, twoMachines } from './sync-fixtures.ts';
import { mergeDir, readOwnRef, readProof, sentDir, typedPath } from './sync-folder.ts';

/** A word that only the Local side has. */
const LOCAL = 'quokka';

const none = () => undefined;
const state = (bare: string, name: string) => parse(git(bare, 'cat-file', 'blob', `${MACHINES}${name}:${STATE_FILE}`)) as Record<string, unknown>;
const commitAt = (bare: string, name: string) => git(bare, 'for-each-ref', '--format=%(objectname)', `${MACHINES}${name}`);
const send = async (machine: Machine, options: Partial<MachineSend> = {}) => (await sendMachine(machine.env, { hostOf: none, ...options })).outcome;

/** The Operator's prompt on a machine, this many minutes ago. */
function types(machine: Machine, minutesAgo = 0): string {
	openPromptNote(machine.home);
	gets(machine.env, 'hello');
	if (minutesAgo) {
		const at = Date.now() / 1000 - minutesAgo * 60;
		utimesSync(typedPath(machine.home), at, at);
	}
	return lastPrompt(machine.home)!;
}

function checkout(url: string): string {
	const dir = gitRepo({ 'a.txt': 'a\n' });
	git(dir, 'add', 'a.txt');
	git(dir, 'commit', '-q', '-m', 'first');
	git(dir, 'remote', 'add', 'origin', url);
	return dir;
}

test('a machine says of itself when it last synced and when the Operator typed; the other one has it with its next sync, in one connection', async () => {
	const { one, two, bare, calls } = await overSsh();
	const prompt = types(one);
	one.write({ [one.path('from-one')]: recordText('From one') });
	await one.synced({ ask: refusedRead });
	assert.equal(await send(one, { ask: refusedRead }), 'sent');
	assert.deepEqual(git(bare, 'ls-tree', '--name-only', `${MACHINES}one`).split('\n'), ['format.yaml', 'machine.yaml']);
	assert.deepEqual(Object.keys(state(bare, 'one')), ['schema', 'machine', 'id', 'synced', 'prompt', 'sessions']);
	assert.equal(state(bare, 'one').prompt, prompt);

	assert.deepEqual(machinesOf(two.env)!.others, []);
	const before = calls().length;
	await two.synced({ send: false });
	assert.equal(calls().slice(before).trim().split('\n').length, 1);
	const { here, others, inUse } = machinesOf(two.env)!;
	assert.deepEqual([here, inUse, others.length, others[0]!.name, others[0]!.state!.prompt], ['two', 'one', 1, 'one', prompt]);
	assert.equal(Date.parse(others[0]!.state!.synced!) <= Date.now(), true);
});

test('it goes out only when the prompt or the work changed or the branch went out, as one commit that its own machine replaces', async () => {
	const { one, two, bare } = await twoMachines();
	const first = types(one, 10);
	await one.synced();
	assert.equal(await send(one), 'sent');
	const commit = commitAt(bare, 'one');
	assert.equal(await send(one), 'same');
	await one.synced();
	assert.equal(await send(one), 'same', 'a sync that brought nothing is no news');
	assert.equal(commitAt(bare, 'one'), commit);

	await two.synced();
	types(one);
	assert.equal(await send(one), 'sent');
	assert.equal(await send(one, { branchSent: true }), 'sent');
	assert.notEqual(state(bare, 'one').prompt, first);
	assert.equal(git(bare, 'rev-list', '--count', `${MACHINES}one`), '1', 'no history');
	assert.equal(await send(two), 'sent');
	assert.equal(git(bare, 'for-each-ref', '--format=%(refname)', MACHINES), `${MACHINES}one\n${MACHINES}two`);
});

test('the prompt that the Operator typed last marks the machine in use, at once and with no remote; a prompt that nobody typed does not', async () => {
	const { one, two, bare } = await twoMachines();
	openPromptNote(one.home);
	assert.equal(machinesOf(one.env)!.inUse, 'one', 'alone, and with no prompt yet');
	types(two, 5);
	assert.equal(await send(two), 'sent');
	await one.synced();
	assert.equal(machinesOf(one.env)!.inUse, 'two');

	execFileSync('mv', [bare, `${bare}.gone`]);
	for (const prompt of ['kalfa request a-thread: Agent infra asks', 'kalfa worker: Agent app gives this session work', 'kalfa worker result 0a1b2c3d: Task feat-x closed', 'continue: Task feat-x (app)', '<task-notification>\n<task-id>a</task-id>']) {
		gets(one.env, prompt);
		assert.equal(machinesOf(one.env)!.inUse, 'two', prompt);
	}
	gets(one.env, 'go on with it');
	assert.equal(machinesOf(one.env)!.inUse, 'one');
	assert.equal(await send(one), 'held');
	assert.match(readOwnRef(one.home)!.fault!, /not/);
	execFileSync('mv', [`${bare}.gone`, bare]);
	assert.equal(await send(one), 'sent', 'the next run sends what waited');
	assert.equal(readOwnRef(one.home)!.fault, undefined);
});

test('a turn end sends it while a merge waits for a person, and hears of the others then too', async () => {
	const { one, two, bare, tip } = await twoMachines();
	const [path] = [one.path('same')];
	one.write({ [path!]: recordText('One text') });
	await one.synced();
	two.write({ [path!]: recordText('Another text') });
	assert.equal((await two.sync()).outcome, 'stopped');
	assert.ok(existsSync(mergeDir(two.home)));
	const remote = tip();
	types(one, 3);
	await send(one);
	const prompt = types(two);
	const outcomes: string[] = [];
	await sendWaiting(two.env, { after: ({ outcome }) => outcomes.push(outcome), hostOf: none });
	assert.deepEqual(outcomes, ['stopped']);
	assert.equal(tip(), remote, 'the branch waits');
	assert.equal(state(bare, 'two').prompt, prompt);
	assert.equal(machinesOf(two.env)!.others[0]!.name, 'one');
});

test('two turns that end together make one push', async () => {
	const { one, bare } = await twoMachines();
	types(one);
	const outcomes = await Promise.all([1, 2, 3].map(() => send(one, { waitMs: 10_000 })));
	assert.deepEqual(outcomes.sort(), ['same', 'same', 'sent']);
	assert.ok(commitAt(bare, 'one'));
});

test('two machines with one name do not replace what the other says: the second one says so and sends nothing', async () => {
	const { one, two, bare } = await twoMachines();
	types(one, 1);
	await send(one);
	const config = join(two.env.HOME!, '.config', 'kalfa', 'config.yaml');
	const text = readFileSync(config, 'utf8');
	writeFileSync(config, text.replace('machine: two', 'machine: one'));
	types(two);
	const held = await sendMachine(two.env, { hostOf: none });
	assert.equal(held.outcome, 'held');
	assert.match(held.reason!, /another machine has the same name/);
	assert.match(held.wayOut!, /machine: in the settings of one of them/);
	assert.equal((state(bare, 'one') as { id: string }).id, readOwnRef(one.home)!.id);
	const known = machinesOf(two.env)!;
	assert.equal(known.twin!.name, 'one');
	assert.deepEqual([known.others, known.inUse], [[], 'one']);
	assert.equal(await send(two), 'held', 'and again at the next end of a turn');

	writeFileSync(config, text);
	assert.equal(await send(two), 'sent');
	assert.deepEqual([machinesOf(two.env)!.twin, machinesOf(two.env)!.others.map(({ name }) => name)], [undefined, ['one']]);
	assert.equal(await send(one), 'same', 'the first one heard nothing of it');
});

test('a push whose answer was lost, and a ref that was taken away, are sent again', async () => {
	const { root, one, two, bare } = await twoMachines();
	types(one, 2);
	await send(one);
	const before = join(root, 'before');
	cpSync(sentDir(one.home), before, { recursive: true });
	types(one, 1);
	await send(one);
	// This machine knows only what it sent before the last one.
	rmSync(sentDir(one.home), { recursive: true });
	renameSync(before, sentDir(one.home));
	types(one);
	assert.equal(await send(one), 'sent');

	await two.synced();
	await assert.rejects(forgetMachine(two.env, 'three', 10_000), /the remote knows no machine three/);
	await assert.rejects(forgetMachine(one.env, 'one', 10_000), /what this machine says of itself/);
	await forgetMachine(two.env, 'one', 10_000);
	assert.equal(commitAt(bare, 'one'), '');
	assert.deepEqual(machinesOf(two.env)!.others, []);
	await one.synced();
	assert.equal(machinesOf(one.env)!.inUse, 'one');
	types(one);
	assert.equal(await send(one), 'sent');
	assert.ok(commitAt(bare, 'one'));
});

test('what another machine says in a newer format, or in one that cannot be read, is named and left alone', async () => {
	const { one, two, bare } = await twoMachines();
	const put = (name: string, files: Record<string, string>) => {
		const blob = (text: string) => execFileSync('git', ['-C', bare, 'hash-object', '-w', '--stdin'], { input: text, encoding: 'utf8' }).trim();
		const tree = execFileSync('git', ['-C', bare, 'mktree'], { input: Object.entries(files).map(([path, text]) => `100644 blob ${blob(text)}\t${path}\n`).join(''), encoding: 'utf8' }).trim();
		git(bare, 'update-ref', `${MACHINES}${name}`, git(bare, 'commit-tree', '-m', name, tree));
	};
	put('newer', { 'format.yaml': `format: ${HOME_FORMAT + 1}\n`, 'machine.yaml': 'schema: 9\nwhat: ever\n' });
	put('broken', { 'format.yaml': `format: ${HOME_FORMAT}\n`, 'machine.yaml': 'schema: 1\nmachine: broken\n' });
	put('empty', {});
	types(one);
	await send(one);
	await two.synced();
	const { others, inUse } = machinesOf(two.env)!;
	assert.deepEqual(others.map(({ name, state: said }) => [name, !!said]), [['broken', false], ['empty', false], ['newer', false], ['one', true]]);
	assert.match(others.find(({ name }) => name === 'newer')!.problem!, /is newer than this kalfa knows .*upgrade kalfa/);
	assert.match(others.find(({ name }) => name === 'broken')!.problem!, /machine\.yaml/);
	assert.equal(inUse, 'one');
});

test('nothing of it goes to a remote that is not shown to be private', async () => {
	const { one, bare } = await overSsh();
	types(one);
	for (const [answer, said] of [['open', /not private/], ['none', /could not show that the remote is private/]] as const) {
		const held = await sendMachine(one.env, { hostOf: none, ask: async () => answer });
		assert.equal(held.outcome, 'held');
		assert.match(held.reason!, said);
	}
	assert.equal(commitAt(bare, 'one'), '');
	assert.equal(await send(one, { ask: refusedRead }), 'sent');
	assert.ok(readProof(one.home));
	types(one);
	assert.equal(await send(one, { ask: async () => assert.fail('asked again the same day') }), 'sent');
});

/** The sessions of machine `one`: in the Shared project and in a Local one, with work and without. */
function working(machine: Machine) {
	const [app, local] = [checkout('git@github.com:o/app.git'), checkout(`git@github.com:me/${LOCAL}.git`)];
	const task = (root: string, id: string, status: 'open' | 'closed' = 'open') => putRecord(root, { id, header: { schema: 1, goal: `The goal of ${id}`, status, started: '2026-12-14', ...(status === 'closed' && { closed: '2026-12-14' }) }, sections: [] }, machine.env);
	const line = (id: string, root: string, name: string) => writeLine(machine.env, sessionHere('booster', id, machine.env), { task: name, repo: root });
	task(app, 'feat-open');
	task(app, 'feat-done', 'closed');
	task(app, 'many-parts');
	task(local, `feat-${LOCAL}`);
	line('w1', app, 'feat-open');
	line('w2', app, 'feat-done');
	line('o1', app, 'many-parts');
	line('l1', local, `feat-${LOCAL}`);
	const thread = (home: string, id: string, session: string, from: string) => {
		mkdirSync(join(home, 'requests'), { recursive: true });
		const opened = openThread({ id, home, summary: `A request about ${id}`, from: { agent: from }, to: 'app', text: 'x', at: new Date().toISOString() });
		writeThread({ ...opened, status: 'taken', taker: sessionHere('booster', session, machine.env) }, 'a thread');
	};
	mkdirSync(machine.local, { recursive: true });
	thread(machine.home, 'shared-thread', 'r1', 'infra');
	thread(machine.local, `${LOCAL}-thread`, 'l2', LOCAL);
	// r2 runs in the Shared project, and its thread is one of the Local home all the same.
	thread(machine.local, `${LOCAL}-other`, 'r2', LOCAL);
	const shared: HostAgentSession[] = [
		{ id: 'w1', dir: app, agent: 'app', role: 'worker' },
		{ id: 'w2', dir: app, agent: 'app', role: 'worker' },
		{ id: 'o1', dir: app, agent: 'app', role: 'orchestrator' },
		{ id: 'r1', dir: app, agent: 'app', role: 'request' },
		{ id: 'r2', dir: app, agent: 'app', role: 'request' },
		{ id: 'm1', dir: app, agent: 'app', role: 'main' },
		{ id: 'x1', dir: join(app, 'gone'), agent: 'app', role: 'worker' },
	];
	const ofLocal: HostAgentSession[] = [
		{ id: 'l1', dir: local, agent: LOCAL, role: 'worker' },
		{ id: 'l2', dir: local, agent: LOCAL, role: 'request' },
		{ id: 'l3', dir: local, agent: LOCAL, role: 'orchestrator' },
	];
	return { shared, ofLocal, app, local, line };
}

test('the sessions in work are the workers, orchestrators and request sessions whose Task or thread is open; nothing of a Local project is in any object that goes to the remote', async () => {
	const { one, two, bare } = await twoMachines();
	const { shared, ofLocal, local, line } = working(one);
	types(one);
	const hostOf = (sessions: HostAgentSession[]) => () => fakeHost([...sessions]).host;
	assert.equal(await send(one, { hostOf: hostOf(shared) }), 'sent');
	const alone = git(bare, 'rev-parse', `${MACHINES}one^{tree}`);
	assert.deepEqual(state(bare, 'one').sessions, [
		{ role: 'orchestrator', host: 'booster', id: 'o1', project: KEY, task: 'many-parts' },
		{ role: 'request', host: 'booster', id: 'r1', project: KEY, threads: ['shared-thread'] },
		{ role: 'worker', host: 'booster', id: 'w1', project: KEY, task: 'feat-open' },
	]);
	assert.equal(await send(one, { hostOf: hostOf([...ofLocal, ...shared]) }), 'same', 'the Local sessions change nothing');
	assert.equal(await send(one, { hostOf: hostOf([...shared, ...ofLocal]), branchSent: true }), 'sent');
	assert.equal(git(bare, 'rev-parse', `${MACHINES}one^{tree}`), alone, 'the state with them is the same to the byte');
	// A session in the Shared project whose line of work is of the Local one says nothing of either.
	line('w1', local, `feat-${LOCAL}`);
	await send(one, { hostOf: hostOf([...shared, ...ofLocal]) });
	assert.deepEqual((state(bare, 'one').sessions as { id: string }[]).map(({ id }) => id), ['o1', 'r1']);

	const objects = git(bare, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n');
	const all = objects.map((name) => execFileSync('git', ['-C', bare, 'cat-file', '-p', name], { encoding: 'utf8' })).join('\n');
	assert.match(all, /many-parts/);
	assert.doesNotMatch(all, new RegExp(LOCAL, 'i'));

	await two.synced();
	assert.deepEqual(machinesOf(two.env)!.others[0]!.state!.sessions!.map(workWords), ['an orchestrator on Task many-parts (app)', 'a request session on request shared-thread (app)']);
});

test('sessions that the host cannot name are not known, which is no empty list', async () => {
	const { one, bare } = await twoMachines();
	const { host } = fakeHost();
	assert.equal(await send(one, { hostOf: () => ({ ...host, sessions: () => { throw new KalfaError('booster list: no core'); } }) }), 'sent');
	assert.ok(!('sessions' in state(bare, 'one')));
	assert.equal(await send(one, { hostOf: () => host }), 'sent');
	assert.deepEqual(state(bare, 'one').sessions, []);
});

test('a machine without a sync list has no ref, no note of a prompt and no other machine', async () => {
	const { one } = await twoMachines();
	const config = join(one.env.HOME!, '.config', 'kalfa', 'config.yaml');
	writeFileSync(config, 'schema: 1\nmachine: one\nmodules: []\n');
	assert.equal(await send(one), 'off');
	assert.equal(machinesOf(one.env), undefined);
	gets(one.env, 'hello');
	assert.ok(!existsSync(typedPath(one.home)));
	assert.equal(git(one.home, 'for-each-ref', KNOWN_MACHINES), '');
});
