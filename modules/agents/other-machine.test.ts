// Task Records and request threads name sessions of another machine (ADR 0004):
// this machine's host does not list them, and they have not ended. Two machines
// here are two settings files over one Memory home, each with its own host.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { memoryHome } from '../../src/core/memory/homes.ts';
import { hostTag } from '../../src/core/host-session.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { waitingResults } from '../../src/core/waiting-results.ts';
import { tempDir } from '../../test/helpers.ts';
import { cloned } from '../../test/space-fixtures.ts';
import { fakeHost, inSession, machine, named, orchestrator, ownArgs, ownClose, ownMachine, request, worker } from '../../test/request-fixtures.ts';
import { readThread, writeThread } from './threads.ts';
import { putRecord } from '../../test/task-fixtures.ts';

/** The same home, seen from the machine `two`. */
function fromTwo(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const config = tempDir();
	mkdirSync(join(config, 'kalfa'));
	writeFileSync(join(config, 'kalfa', 'config.yaml'), 'schema: 1\nmachine: two\nmodules: [agents]\n');
	return { ...env, XDG_CONFIG_HOME: config, XDG_CACHE_HOME: tempDir() };
}

/** A thread from Agent work to Agent infra, asked in session w1 and taken by the request session r1 of machine `one`. */
async function takenThere() {
	const { base, app, infra } = machine();
	const there = fakeHost([], { 'github.com/o/infra': infra, 'github.com/o/app': app });
	await request(app, inSession(base, 'w1'), ['new', '--to', 'infra', '--summary', 'A database'], 'Please.', there.host);
	await request(infra, inSession(base, 'new0'), ['take', 'a-database'], '', there.host);
	return { base, two: fromTwo(base), app, infra, folders: { 'github.com/o/infra': infra, 'github.com/o/app': app }, thread: () => readThread([memoryHome(base)], 'a-database') };
}

test("a nudge for a side that another machine's session holds starts nothing and is typed into no session here", async () => {
	const { two, app, infra, folders, thread } = await takenThere();
	// Its ids can be the same as those of the other machine's host.
	const { host, calls } = fakeHost([{ id: 'w1', dir: app, agent: 'work' }, { id: 'new0', dir: infra, agent: 'infra', role: 'request' }], folders);
	const asked = await request(infra, inSession(two, 'x'), ['ask', 'a-database'], 'Which one?', host);
	assert.match(asked.out, /^no nudge to Agent work: booster session w1 on one holds its side of the thread, which goes on there$/m);
	const replied = await request(app, inSession(two, 'y'), ['reply', 'a-database'], 'Postgres.', host);
	assert.match(replied.out, /^no nudge to Agent infra: booster session new0 on one holds its side/m);
	assert.deepEqual(calls, []);
	assert.deepEqual([thread().status, thread().sessions], ['taken', { receiver: named('new0') }], 'the thread tells the other side');
});

test("a session started here for a side is this machine's, and goes on with it also when the other side is on the other machine", async () => {
	const { two, app, infra, folders, thread } = await takenThere();
	const { host, calls } = fakeHost([], folders);
	await request(app, inSession(two, 'y'), ['new', '--to', 'infra', '--summary', 'A queue'], 'Please.', host);
	const queue = () => readThread([memoryHome(two)], 'a-queue');
	assert.deepEqual([queue().from.session, queue().sessions?.receiver], [named('y', 'two'), named('new0', 'two')]);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['start', infra]]);
	assert.equal(thread().sessions?.receiver?.machine, 'one', 'one id in two hosts is two sessions');
	const start = await request(infra, inSession(two, 'new0'), ['take', 'a-queue'], '', host);
	assert.equal(start.error, undefined);
	assert.deepEqual(queue().taker, named('new0', 'two'));
});

test("the end of a thread is left for no session here when another machine's asked, and closes only this machine's request sessions", async () => {
	for (const [verb, text, side] of [['done', '', 'app'], ['drop', 'Not needed.', 'infra']] as const) {
		const setup = await takenThere();
		const { two, base, folders, infra } = setup;
		const { host, calls } = fakeHost([{ id: 'new0', dir: infra, agent: 'infra', role: 'request' }, { id: 'wm', dir: setup.app, agent: 'work', role: 'main' }], folders);
		if (verb === 'done') await request(infra, inSession(base, 'new0'), ['answer', 'a-database'], 'It runs.', undefined);
		const ended = await request(setup[side], inSession(two, 'z'), [verb, 'a-database'], text, host);
		assert.equal(ended.error, undefined);
		assert.match(ended.out, /^the thread tells booster session w1 on one that it ended; nothing is sent there from this machine$/m);
		assert.deepEqual(calls, [], verb);
		assert.deepEqual([...waitingResults(two), ...waitingResults(base)], [], "no main session gets another machine's result");
	}
});

test("the result of a Task whose starting session is on another machine stays in its record, and the worker's session stays open", async () => {
	const setup = ownMachine();
	const { closeIn, worker: own } = await ownClose(setup, setup.main, 'holds — merged as abc123');
	const two = fromTwo(own);
	const result = closeIn(two);
	assert.match(result?.notice ?? '', /the result of Task feat-own is for booster session i1 on one, another machine, and nothing is sent there from here; its Task Record holds it/);
	assert.deepEqual(setup.calls, [], 'no prompt, also not to the local session of the same id, and no close');
	assert.deepEqual(waitingResults(two), []);
	assert.equal(setup.told.length, 0);
});

test("nothing starts here for the Task or the thread that another machine's session holds", async () => {
	const setup = ownMachine();
	await orchestrator(setup.infra, setup.main, ['--name', 'both', 'Both', '--done-when', 'it works'], setup.host);
	await worker(setup.infra, setup.main, ownArgs(), setup.host);
	setup.calls.length = 0;
	// The sessions on the other machine are none of this host's.
	setup.sessions.splice(3);
	const two = fromTwo(setup.main);
	const again = await orchestrator(setup.infra, two, ['--name', 'both', 'Both', '--done-when', 'it works'], setup.host);
	assert.match(again.error ?? '', /^Task 'both' is held by booster session new3 on one, another machine, so nothing starts for it here\.\nNothing is known here of machine one: it has said nothing of itself\.\nTell the Operator\. To go on with it on this machine, after their yes: kalfa agents orchestrator --name both --here$/);
	assert.match((await worker(setup.infra, two, ownArgs(), setup.host)).error ?? '', /^Task 'feat-own' is held by booster session i1 on one, another machine[^]*kalfa agents worker --branch feat\/own --here$/);

	const { base, two: there, infra } = await takenThere();
	const repo = cloned();
	const { host, calls } = fakeHost([], { 'github.com/o/infra': repo.main });
	const refused = await request(infra, inSession(there, 'x'), ['worker', 'a-database', '--branch', 'feat/db', 'Make it', '--done-when', 'it runs'], '', host);
	assert.match(refused.error ?? '', /^Thread 'a-database' is held by booster session new0 on one, another machine[^]*kalfa agents worker --for a-database --branch feat\/db --here/);
	assert.deepEqual([...setup.calls, ...calls], []);
	assert.equal((await request(infra, inSession(base, 'new0'), ['worker', 'a-database', '--branch', 'feat/db', 'Make it', '--done-when', 'it runs'], '', host)).error, undefined, 'on its own machine it starts');
});

test('a worker with a name goes on here only with --here, also for a thread; the record names the session here then, with the goal it has', async () => {
	const setup = ownMachine();
	const args = ['--name', 'why-slow', 'Find it', '--done-when', 'it is found'];
	await worker(setup.infra, setup.main, args, setup.host);
	setup.sessions.splice(3);
	setup.calls.length = 0;
	const two = fromTwo(setup.main);
	assert.match((await worker(setup.infra, two, args, setup.host)).error ?? '', /^Task 'why-slow' is held by booster session new3 on one, another machine[^]*kalfa agents worker --name why-slow --here$/, 'by its own session, not by the one that started it');
	assert.deepEqual(setup.calls, []);
	const moved = await worker(setup.infra, two, ['--name', 'why-slow', '--here'], setup.host);
	assert.equal(moved.error, undefined);
	assert.match(moved.out, /^Task 'why-slow' was held by booster session new3 on one; it goes on here\.$/m);
	const { header } = readRecord(setup.repo.main, 'why-slow', setup.base)!;
	assert.deepEqual([header.goal, header.starter, header.session], ['Find it', named('i1', 'two'), named(setup.sessions.at(-1)!.id, 'two')]);
	assert.match((await worker(setup.infra, setup.main, ['--name', 'other', '--here'], setup.host)).error ?? '', /there is no open Task 'other' of a worker to go on with: give the goal/);

	const { two: there, infra } = await takenThere();
	const { host, calls } = fakeHost([], { 'github.com/o/infra': cloned().main });
	const refused = await request(infra, inSession(there, 'x'), ['worker', 'a-database', '--name', 'why-slow', 'Find it', '--done-when', 'it is found'], '', host);
	assert.match(refused.error ?? '', /^Thread 'a-database' is held by booster session new0 on one, another machine[^]*kalfa agents worker --for a-database --name why-slow --here/);
	assert.deepEqual(calls, []);
});

test("a name without a machine, from before it had one, is this machine's", async () => {
	const { base, app, infra, folders, thread } = await takenThere();
	const { machine: _, ...old } = named('new0');
	writeThread({ ...thread(), taker: old, sessions: { receiver: old } }, 'a thread from before');
	const { host, calls, sessions } = fakeHost([{ id: 'new0', dir: infra, agent: 'infra', role: 'request' }], folders);
	await request(infra, inSession(base, 'new0'), ['ask', 'a-database'], 'Which?', host);
	calls.length = 0;
	await request(app, inSession(base, 'w1'), ['reply', 'a-database'], 'Postgres.', host);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', 'new0']]);
	sessions.length = 0;
	await request(infra, inSession(base, 'new0'), ['ask', 'a-database'], 'Which size?', host);
	calls.length = 0;
	await request(app, inSession(base, 'w1'), ['reply', 'a-database'], 'Small.', host);
	assert.deepEqual(calls.map((c) => c[0]), ['start'], 'it has ended, so another one starts');

	const own = ownMachine();
	await orchestrator(own.infra, own.main, ['--name', 'both', 'Both', '--done-when', 'it works'], own.host);
	const record = readRecord(own.repo.main, 'both', own.base)!;
	const { machine: _m, ...session } = record.header.session!;
	putRecord(own.repo.main, { ...record, header: { ...record.header, session } }, own.base);
	own.sessions.splice(3);
	assert.equal((await orchestrator(own.infra, own.main, ['--name', 'both', 'Both', '--done-when', 'it works'], own.host)).error, undefined);
	assert.equal(hostTag(named('s1')), hostTag(old).replace('new0', 's1'), 'the shim knows no machine');
});
