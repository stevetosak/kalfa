// Work on two machines (ADR 0004; Part 6 of docs/plan-memory-sync.md): each has
// its own HOME, settings, Memory homes, checkouts and session host, and one
// bare repository here stands for the remote between them. A request session
// starts where the Operator is, and what a session on the other machine holds
// goes on here only when the Operator says so.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { registryPath } from '../../src/core/agents.ts';
import type { HostAgentSession } from '../../src/core/agent-host.ts';
import { headCommit } from '../../src/core/git.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { captureIo, gitRepo, tempDir } from '../../test/helpers.ts';
import { fakeHost, handlerContext, inSession, named, orchestrator, promptsOf, request, worker } from '../../test/request-fixtures.ts';
import { gets } from '../../test/shim-fixtures.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { sendMachine } from '../sync/machine-ref.ts';
import { openPromptNote } from '../sync/machines.ts';
import { git, type Machine, overSsh, refusedRead } from '../sync/sync-fixtures.ts';
import { noteState, typedPath } from '../sync/sync-folder.ts';
import { sessionStartHandler } from './handlers.ts';
import { takeText } from './nudge.ts';
import { readThread, type Thread, threadPath, writeThread } from './threads.ts';

// kalfa asks the session host for its sessions; the one of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const REGISTRY = ['schema: 1', 'agents:', '  infra:', '    store: github.com/o/infra', '  work:', '    store: github.com/o/app', ''].join('\n');

/** One machine with its checkouts and the sessions of its host. */
interface Place {
	machine: Machine;
	env: NodeJS.ProcessEnv;
	app: string;
	infra: string;
	sessions: HostAgentSession[];
	host: ReturnType<typeof fakeHost>['host'];
	calls: string[][];
	/** Sends and takes in, as the end of a turn and the next session start do. */
	sync(): Promise<void>;
	/** The Operator types here, this many minutes ago. */
	types(minutesAgo?: number): void;
	thread(id: string): Thread;
}

async function twoPlaces(): Promise<{ one: Place; two: Place; bare: string; mode: (mode: string) => void }> {
	const world = await overSsh();
	for (const name of ['app', 'infra']) {
		const seed = gitRepo({ 'kalfa.yaml': 'schema: 1\n', '.gitignore': '.kalfa/\n' });
		git(seed, 'add', 'kalfa.yaml', '.gitignore');
		git(seed, 'commit', '-q', '-m', 'init');
		git(seed, 'branch', '-M', 'main');
		mkdirSync(join(world.root, 'o'), { recursive: true });
		git(world.root, 'clone', '-q', '--bare', seed, join(world.root, 'o', `${name}.git`));
	}
	const placeOf = (machine: Machine): Place => {
		const config = join(machine.env.HOME!, '.config', 'kalfa', 'config.yaml');
		writeFileSync(config, readFileSync(config, 'utf8').replace('modules: [sync]', 'modules: [sync, agents]'));
		const [app, infra] = ['app', 'infra'].map((name) => {
			const dir = join(world.root, machine.name, 'repos', name);
			git(world.root, 'clone', '-q', `git@github.com:o/${name}.git`, dir);
			return dir;
		}) as [string, string];
		const { host, calls, sessions } = fakeHost([], { 'github.com/o/app': app, 'github.com/o/infra': infra });
		openPromptNote(machine.home);
		return {
			machine, env: machine.env, app, infra, sessions, host, calls,
			async sync() {
				await machine.synced({ ask: refusedRead });
				const { outcome, reason } = await sendMachine(machine.env, { hostOf: () => host, ask: refusedRead });
				assert.ok(outcome === 'sent' || outcome === 'same', reason);
				await machine.synced({ ask: refusedRead });
			},
			types(minutesAgo = 0) {
				gets(machine.env, 'go on');
				const at = Date.now() / 1000 - minutesAgo * 60;
				utimesSync(typedPath(machine.home), at, at);
			},
			thread: (id) => readThread([machine.home], id),
		};
	};
	const [one, two] = [placeOf(world.one), placeOf(world.two)];
	one.machine.write({ [registryPath('').replace(/^\//, '')]: REGISTRY });
	await one.sync();
	await two.sync();
	return { one, two, bare: world.bare, mode: world.mode };
}

/** Makes the thread as old as if it were written `minutes` ago. */
function age({ machine, thread }: Place, id: string, minutes: number): void {
	const at = new Date(Date.now() - minutes * 60_000).toISOString();
	writeThread({ ...thread(id), created: at, ...(thread(id).nudged && { nudged: at }) }, 'time goes by');
	assert.ok(readFileSync(threadPath(machine.home, id), 'utf8').includes(at));
}

const START = ['--branch', 'feat/own', 'Make', 'my change', '--done-when', 'it is merged'];

const outsideRepos = (place: Place) => join(place.machine.env.HOME!, 'somewhere');
/** What booster runs when it refreshes its view. */
const renudge = (place: Place, ...args: string[]) => {
	mkdirSync(outsideRepos(place), { recursive: true });
	return request(outsideRepos(place), place.env, ['nudge', ...args], '', place.host);
};

test('a new thread gets its request session on the machine in use only, also when the hosts of both run kalfa agents request nudge; a prompt that moves the mark moves that too', async () => {
	const { one, two } = await twoPlaces();
	two.types(10);
	one.types();
	await one.sync();
	await two.sync();
	const asked = await request(two.app, inSession(two.env, 'w1'), ['new', '--to', 'infra', '--summary', 'A database'], 'Please.', two.host);
	assert.equal(asked.error, undefined);
	assert.match(asked.out, /no nudge to Agent infra: one is the machine in use \(the Operator typed there last, .*\), so its request session starts there, and the thread waits for that\. Once the Operator types a prompt here, kalfa agents request nudge starts it on this machine/);
	assert.deepEqual(two.calls, []);
	assert.equal(two.thread('a-database').nudged, undefined);
	await two.sync();
	await one.sync();

	assert.equal((await renudge(one)).out, '', 'too young: a delivery can still be under way');
	age(one, 'a-database', 2);
	assert.match((await renudge(one)).out, /^a-database: started request session new0 of Agent infra/);
	assert.deepEqual(one.calls, [['start', one.infra, 'infra', 'request', takeText(one.thread('a-database'))]]);
	await one.sync();
	await two.sync();
	two.types();
	age(two, 'a-database', 10);
	assert.match((await renudge(two)).out, /a-database: no nudge to Agent infra: booster session new0 on one holds its side of the thread/);
	assert.deepEqual(two.calls, [], 'nor where the mark is now, since a session on the other machine has it');

	// A thread that waits starts where the Operator types next.
	one.types(5);
	await two.sync();
	await one.sync();
	const second = await request(one.app, inSession(one.env, 'w2'), ['new', '--to', 'infra', '--summary', 'A queue'], 'Please.', one.host);
	assert.match(second.out, /two is the machine in use/);
	age(one, 'a-queue', 2);
	for (const prompt of ['kalfa worker result: Task feat-x closed', 'kalfa request a-database: Agent infra answered', takeText(one.thread('a-queue')), 'continue: Task feat-x (app)']) gets(one.env, prompt);
	assert.match((await renudge(one)).out, /a-queue: no nudge to Agent infra: two is the machine in use/);
	gets(one.env, 'hello again');
	assert.match((await renudge(one)).out, /a-queue: started request session new1/);
	assert.equal(one.calls.filter(([what]) => what === 'start').length, 2, 'one session for each thread');
	for (const prompt of [...promptsOf(one.calls), ...promptsOf(two.calls)]) {
		one.types(30);
		gets(one.env, prompt);
		await one.sync();
		assert.notEqual(readMark(one), 'one', `no prompt of the host moves the mark: ${prompt}`);
	}
});

test('the mark refuses nothing: on the machine that is not in use sessions start, take, answer and write as ever', async () => {
	const { one, two } = await twoPlaces();
	one.types();
	await one.sync();
	await two.sync();
	assert.equal(await readMark(two), 'one');
	const ok = async (cwd: string, args: string[], stdin = '', env: NodeJS.ProcessEnv = two.env) => {
		const io = captureIo(cwd, env, stdin);
		assert.equal(await main(args, io), 0, `kalfa ${args.join(' ')}: ${io.stderr.join('\n')}`);
	};
	await ok(two.app, ['rules', 'add', '--layer', 'project', '--summary', 'A rule']);
	await ok(two.app, ['planner', 'task', 'start', '--task', 'by-hand', '--done-when', 'it is done', 'A goal']);
	await ok(two.app, ['planner', 'section', 'close', 'One', '--task', 'by-hand'], '**Done:** half\n\n**Next:** more');
	two.sessions.push({ id: 'm2', dir: two.app, agent: 'work', role: 'main' });
	const main2 = { ...inSession(two.env, 'm2'), KALFA_AGENT: 'work', KALFA_AGENT_ROLE: 'main' };
	for (const started of [await worker(two.app, main2, START, two.host), await orchestrator(two.app, main2, ['--name', 'both', 'Both', '--done-when', 'it works'], two.host)]) assert.equal(started.error, undefined);
	assert.equal((await request(two.app, main2, ['new', '--to', 'infra', '--summary', 'A database'], 'Please.', two.host)).error, undefined);
	const r = inSession(two.env, 'r1');
	for (const [args, text] of [[['take', 'a-database'], ''], [['answer', 'a-database'], 'It runs.']] as const) assert.equal((await request(two.infra, r, [...args], text, two.host)).error, undefined);
	assert.equal((await request(two.app, main2, ['done', 'a-database'], '', two.host)).error, undefined);
	assert.equal(await readMark(two), 'one', 'and none of it moves the mark');
});

const readMark = (place: Place) => {
	const io = captureIo(place.app, { ...place.env });
	return main(['sync', 'machines', '--json'], io).then(() => JSON.parse(io.stdout.join('')).machines.find((m: { 'in-use': boolean }) => m['in-use']).name);
};

test('a thread that a session on the other machine holds starts nothing here until the Operator goes on with it; the thread names the new session, and the other side is told', async () => {
	const { one, two } = await twoPlaces();
	one.types(3);
	await request(one.app, inSession(one.env, 'w1'), ['new', '--to', 'infra', '--summary', 'A database'], 'Please.', one.host);
	assert.equal((await request(one.infra, inSession(one.env, 'new0'), ['take', 'a-database'], '', one.host)).error, undefined);
	await one.sync();
	two.types();
	await two.sync();

	const listed = sessionStartHandler(() => two.host)({ name: 'session.start', harness: 'claude', sessionId: 's', cwd: two.infra, source: 'startup' }, handlerContext(two.infra, { ...two.env, KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' }));
	assert.match(listed?.context ?? '', /- a-database \(taken, work → infra\) \[taken on one, asked on one\]: A database/);
	const refused = await renudge(two, 'a-database');
	assert.match(refused.error!, /^Thread 'a-database' is held by booster session new0 on one, another machine, so nothing starts for it here\.\nMachine one: last synced this minute; booster session new0 was in work on it then\.\nTell the Operator\. To go on with it on this machine, after their yes: kalfa agents request nudge a-database --here$/);
	assert.equal(two.calls.length, 0);

	assert.match((await renudge(two, 'a-database', '--here')).error!, /nothing is written there from a Local project or from outside every repository/);
	const here = await request(two.infra, two.env, ['nudge', 'a-database', '--here'], '', two.host);
	assert.equal(here.error, undefined);
	assert.match(here.out, /^Thread 'a-database' was held by booster session new0 on one; it goes on here\.\nMachine one: last synced this minute; booster session new0 was in work on it then\.\nstarted request session new0 of Agent infra/);
	assert.deepEqual(two.calls.map((c) => c.slice(0, 4)), [['start', two.infra, 'infra', 'request']]);
	assert.match(promptsOf(two.calls)[0]!, /^kalfa request a-database: this session goes on here with the thread .* as the receiving Agent infra: go on with its work\.$/);
	const moved = two.thread('a-database');
	assert.deepEqual([moved.status, moved.taker, moved.sessions?.receiver], ['taken', named('new0', 'two'), named('new0', 'two')]);

	await two.sync();
	await one.sync();
	const there = sessionStartHandler(() => one.host)({ name: 'session.start', harness: 'claude', sessionId: 's', cwd: one.infra, source: 'resume' }, handlerContext(one.infra, { ...inSession(one.env, 'new0'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'request' }));
	assert.match(there?.context ?? '', /No live thread names this session\. These are in work on another machine, so do not go on with one of them here.*\n- a-database \(taken, work → infra\) \[taken on two\]: A database/);

	// The asking side goes on here too, with the session that says so as the one the end goes to.
	await request(two.infra, inSession(two.env, 'new0'), ['answer', 'a-database'], 'It runs.', two.host);
	two.calls.length = 0;
	const asker = await request(two.app, inSession(two.env, 'm1'), ['nudge', 'a-database', '--here'], '', two.host);
	assert.equal(asker.error, undefined);
	assert.match(promptsOf(two.calls)[0]!, /as the asking Agent work: answer the question, or check the answer's proof/);
	assert.deepEqual([two.thread('a-database').from.session, two.thread('a-database').sessions?.asker], [named('m1', 'two'), named('new1', 'two')]);
	assert.match((await request(two.infra, two.env, ['nudge', 'a-database', '--here'], '', two.host)).error!, /no session on another machine holds 'a-database'/);
});

test("a worker's Task goes on here with --here, after what is known of the other side: its last sync, whether it was in work, and whether the code is here", async () => {
	const { one, two } = await twoPlaces();
	one.sessions.push({ id: 'm1', dir: one.app, agent: 'work', role: 'main' });
	const started = await worker(one.app, inSession(one.env, 'm1'), START, one.host);
	assert.equal(started.error, undefined);
	const there = join(one.app, '..', 'app.worktrees', 'feat-own');
	writeFileSync(join(there, 'new.txt'), 'x\n');
	git(there, 'add', 'new.txt');
	git(there, 'commit', '-q', '-m', 'work');
	const before = readRecord(one.app, 'feat-own', one.env)!;
	putRecord(one.app, { ...before, sections: [{ title: 'Half', closedAt: new Date().toISOString(), machine: 'one', ...headCommit(there), parts: new Map([['Done', 'half'], ['Next', 'the rest']]) }] }, one.env);
	await one.sync();
	await two.sync();

	const m2 = inSession(two.env, 'm2');
	const refused = await worker(two.app, m2, START, two.host);
	assert.match(refused.error!, /^Task 'feat-own' is held by booster session m1 on one, another machine, so nothing starts for it here\.\nMachine one: last synced this minute; booster session new0 was in work on it then\.\nIts code: the branch feat\/own is not on this machine, nor on origin as of the last fetch\.\nThe last Section closed on one, another machine, at commit [0-9a-f]{12} with 1 commit not pushed\. That commit is NOT in this repository: push it on one.*\nTell the Operator\. To go on with it on this machine, after their yes: kalfa agents worker --branch feat\/own --here$/);
	assert.equal(two.calls.length, 0);
	assert.match((await worker(two.app, m2, ['--branch', 'feat/other', '--here'], two.host)).error!, /there is no open Task 'feat-other' to go on with/);

	git(there, 'push', '-q', 'origin', 'feat/own');
	git(two.app, 'fetch', '-q', 'origin');
	one.sessions.splice(0);
	await one.sync();
	await two.sync();
	const here = await worker(two.app, m2, ['--branch', 'feat/own', '--here'], two.host);
	assert.equal(here.error, undefined);
	assert.match(here.out, /^Task 'feat-own' was held by booster session m1 on one; it goes on here\.\nMachine one: last synced this minute; no session was in work on it then\.\nIts code: the branch feat\/own is on origin and not on this machine\.\nThe last Section closed on one, .*; that commit is here\./);
	assert.deepEqual(two.calls.map((c) => c.slice(0, 4)), [['start', join(two.app, '..', 'app.worktrees', 'feat-own'), 'work', 'worker']]);
	assert.equal(readFileSync(join(two.app, '..', 'app.worktrees', 'feat-own', 'new.txt'), 'utf8'), 'x\n');
	const record = readRecord(two.app, 'feat-own', two.env)!;
	assert.deepEqual([record.header.starter, record.header.goal, record.sections.length], [named('m2', 'two'), 'Make my change', 1]);
	await two.sync();
	await one.sync();
	assert.match((await worker(one.app, inSession(one.env, 'm1'), START, one.host)).error!, /^Task 'feat-own' is held by booster session m2 on two, another machine/, 'and there it is held here now');
});

test("an orchestrator's Task goes on here with --here, and its record names both sessions of this machine", async () => {
	const { one, two } = await twoPlaces();
	const order = ['--name', 'both', 'Both', '--done-when', 'it works'];
	const asMain = (place: Place, id: string) => {
		place.sessions.push({ id, dir: place.app, agent: 'work', role: 'main' });
		return { ...inSession(place.env, id), KALFA_AGENT: 'work', KALFA_AGENT_ROLE: 'main' };
	};
	assert.equal((await orchestrator(one.app, asMain(one, 'm1'), order, one.host)).error, undefined);
	await one.sync();
	await two.sync();
	const m2 = asMain(two, 'm2');
	const refused = await orchestrator(two.app, m2, order, two.host);
	assert.match(refused.error!, /^Task 'both' is held by booster session new0 on one, another machine[^]*booster session new0 was in work on it then[^]*kalfa agents orchestrator --name both --here$/);
	const here = await orchestrator(two.app, m2, ['--name', 'both', '--here'], two.host);
	assert.equal(here.error, undefined);
	assert.match(here.out, /it goes on here\.[^]*Task both exists from an earlier start/);
	const { header } = readRecord(two.app, 'both', two.env)!;
	assert.deepEqual([header.starter, header.session, header.goal], [named('m2', 'two'), named('new0', 'two'), 'Both']);
});

test('a Task that this machine has not heard of goes on here with --here after one sync; when that brings nothing in, a start without a goal says why and one with a goal goes on', async () => {
	const { one, two, mode } = await twoPlaces();
	const asMain = (place: Place, id: string) => {
		place.sessions.push({ id, dir: place.app, agent: 'work', role: 'main' });
		return { ...inSession(place.env, id), KALFA_AGENT: 'work', KALFA_AGENT_ROLE: 'main' };
	};
	const [m1, m2] = [asMain(one, 'm1'), asMain(two, 'm2')];
	const later = () => noteState(two.machine.home, { tried: new Date(Date.now() - 11_000).toISOString() });
	assert.equal((await worker(one.app, m1, START, one.host)).error, undefined);
	assert.equal((await orchestrator(one.app, m1, ['--name', 'both', 'Both', '--done-when', 'it works'], one.host)).error, undefined);
	await one.sync();
	assert.equal(readRecord(two.app, 'feat-own', two.env), undefined);
	later();
	const here = await worker(two.app, m2, ['--branch', 'feat/own', '--here'], two.host);
	assert.equal(here.error, undefined);
	assert.match(here.out, /^Task 'feat-own' was held by booster session m1 on one; it goes on here\./);
	assert.equal((await orchestrator(two.app, m2, ['--name', 'both', '--here'], two.host)).error, undefined, 'the same sync brought it');

	assert.equal((await worker(one.app, m1, ['--name', 'look', 'Look', '--done-when', 'it is known'], one.host)).error, undefined);
	await one.sync();
	mode('gone');
	later();
	two.calls.length = 0;
	const why = /no Task Record 'look' on this machine, and another one can have it, .* Shared home: .*Network is unreachable/;
	assert.match((await worker(two.app, m2, ['--name', 'look', '--here'], two.host)).error!, why);
	assert.deepEqual(two.calls, []);
	const anew = await worker(two.app, m2, ['--name', 'look', 'Look', '--done-when', 'it is known', '--here'], two.host);
	assert.equal(anew.error, undefined, 'no other machine holds up the work here');
	assert.match(anew.out, new RegExp(`^${why.source}[^]*\\nTask look started`));
});

test('a worker of a thread that went on here is not started twice without a word, when the other machine still has one at its Task', async () => {
	const { one, two } = await twoPlaces();
	one.types(3);
	await request(one.app, inSession(one.env, 'w1'), ['new', '--to', 'infra', '--summary', 'A database'], 'Please.', one.host);
	await request(one.infra, inSession(one.env, 'new0'), ['take', 'a-database'], '', one.host);
	const order = ['worker', 'a-database', '--branch', 'feat/db', 'Make it', '--done-when', 'it runs'];
	assert.equal((await request(one.infra, inSession(one.env, 'new0'), order, '', one.host)).error, undefined);
	await one.sync();
	two.types();
	await two.sync();
	assert.equal((await request(two.infra, two.env, ['nudge', 'a-database', '--here'], '', two.host)).error, undefined);
	two.calls.length = 0;
	const session = { ...inSession(two.env, 'new0'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'request' };
	const refused = await request(two.infra, session, order, '', two.host);
	assert.match(refused.error!, /^Task 'feat-db' is held by booster session new1 on one, another machine[^]*kalfa agents worker --for a-database --branch feat\/db --here$/);
	assert.deepEqual(two.calls, []);
	const here = await request(two.infra, session, ['worker', 'a-database', '--branch', 'feat/db', '--here'], '', two.host);
	assert.equal(here.error, undefined);
	assert.match(two.thread('a-database').messages.at(-1)!.text!, /Worker session new1 on Task feat-db: Make it\nDone when: it runs/);
});
