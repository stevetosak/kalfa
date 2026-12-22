// A worker with a name and no branch against a fake host (ADR 0005): its start
// in the main checkout, how it finds its own Task there beside other sessions,
// what is refused, and its close.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentHost } from '../../src/core/agent-host.ts';
import { isAgentPrompt } from '../../src/core/agent-host.ts';
import { continuePrompt } from '../../src/core/continue-word.ts';
import { dispatch } from '../../src/core/dispatcher.ts';
import type { CoreEvent } from '../../src/core/events.ts';
import { readLine, writeLine } from '../../src/core/line-of-work.ts';
import { memoryHome } from '../../src/core/memory/homes.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { waitingResults } from '../../src/core/waiting-results.ts';
import { agentEnv, cli, end, handlerContext, inSession, modulesOf, named, orchestrator, ownArgs, ownMachine, promptsOf, request, worker } from '../../test/request-fixtures.ts';
import { git } from '../../test/space-fixtures.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { readThread } from './threads.ts';
import { NAMED_WORKER_LINE, namedWorkerPrompt } from './worker.ts';

const args = (name = 'why-slow', ...more: string[]) => ['--name', name, ...more, 'Find', 'what is slow', '--done-when', 'the cause is named with its proof'];

/** The main session i1 of Agent infra has started a worker per name; each is a live session with an environment of its own. */
async function started(...names: string[]) {
	const setup = ownMachine();
	const workers = [];
	for (const name of names.length ? names : ['why-slow']) {
		const { out, error } = await worker(setup.infra, setup.main, args(name), setup.host);
		assert.equal(error, undefined);
		const id = setup.sessions.at(-1)!.id;
		workers.push({ id, out, task: name, env: agentEnv(setup.base, id, 'worker') });
	}
	setup.calls.length = 0;
	return { ...setup, root: setup.repo.main, workers, own: workers[0]! };
}

/** The branches and the worktrees of the repository, and what git shows as changed there. */
const stateOf = (root: string) => [['for-each-ref', '--format=%(refname) %(objectname)'], ['worktree', 'list'], ['status', '--short']].map((command) => git(root, ...command));

test('it gets the kind of its work with --kind', async () => {
	const { base, infra, main, repo, host, calls } = ownMachine();
	assert.equal((await worker(infra, main, [...args(), '--kind', 'research'], host)).error, undefined);
	assert.equal(readRecord(repo.main, 'why-slow', base)!.header.kind, 'research');
	assert.match(promptsOf(calls)[0]!, / The kind of this work is research\. /);
});

test('it starts in the main checkout with no branch and no worktree; its Task names its source and its own session', async () => {
	const { base, infra, main, repo, host, calls } = ownMachine();
	const before = stateOf(repo.main);
	const { out, error } = await worker(infra, main, args(), host);
	assert.equal(error, undefined);
	assert.match(out, /^Task why-slow started: .*why-slow\.md\nStarted worker session new3 of Agent infra in .*\/proj on Task why-slow\.\nIts Task close tells this session the result, as a later prompt: do not wait in this turn\.$/);
	assert.deepEqual(calls, [['start', repo.main, 'infra', 'worker', namedWorkerPrompt('infra', { starter: named('i1') }, 'why-slow')]]);
	const [prompt] = promptsOf(calls);
	assert.ok(isAgentPrompt(prompt!) && !prompt!.includes('\n'), 'the host types it, and the idle guard lets it pass');
	for (const says of [/in session i1 as Task why-slow\./, /works in the repository's main checkout/, /change no file of a repository there and commit nothing/, /scratch folder/, /The result is the answer in the Task Record/]) assert.match(prompt!, says);
	const { header } = readRecord(repo.main, 'why-slow', base)!;
	assert.deepEqual([header.goal, header['done-when'], header.starter, header.session, header.status], ['Find what is slow', 'the cause is named with its proof', named('i1'), named('new3'), 'open']);
	assert.deepEqual([header.branch, header.parts, header.thread], [undefined, undefined, undefined]);
	const line = readLine(base, named('new3'));
	assert.deepEqual([line?.task, line?.repo], ['why-slow', repo.main]);
	assert.deepEqual(stateOf(repo.main), before);
	assert.equal(existsSync(join(repo.dir, 'proj.worktrees')), false);

	const { tasks } = JSON.parse((await cli(host, repo.main, main, ['task', 'list', '--json'])).out);
	assert.deepEqual(['branch', 'session', 'starter'].map((key) => tasks[0][key]), [undefined, named('new3'), named('i1')]);
});

test('--name goes with neither --branch nor --base, and a name that another Task or a branch has is refused', async () => {
	const { infra, main, host, root, base, calls } = await started('why-slow');
	const says = async (argv: string[]) => (await worker(infra, main, argv, host)).error ?? '';
	const alone = /--name starts a worker with no branch, so it goes with neither --branch nor --base/;
	assert.match(await says(args('x', '--branch', 'feat/x')), alone);
	assert.match(await says(args('x', '--base', 'main')), alone);
	assert.match(await says(['--name', 'x', 'No finish line']), /give --branch <name> \(or --name <name>/);
	assert.match(await says(args('/')), /--name '\/' names no Task/);

	git(root, 'branch', 'feat/mine');
	assert.match(await says(args('feat-mine')), /--name feat-mine: the branch feat\/mine has the Task of that name, so its sessions would write in the worker's; give another --name/);
	assert.match(await says(args()), /worker session new3 already works on Task why-slow; give another --name for other work/);
	assert.equal((await orchestrator(infra, main, ['--name', 'both', 'Both', '--done-when', 'it works'], host)).error, undefined);
	assert.match(await says(args('both')), /Task 'both' exists \(open, and is no worker's with a name\); give another --name/);
	assert.match((await orchestrator(infra, main, ['--name', 'why-slow', 'Both', '--done-when', 'it works'], host)).error ?? '', /Task 'why-slow' exists \(open, and is no orchestrator's\); give another --name/);
	assert.match(await says(ownArgs('why-slow')), /Task 'why-slow' exists \(open\); name another branch/, 'a worker on a branch takes over none with a name');
	assert.equal(await says(ownArgs()), '');
	assert.match(await says(args('feat-own')), /Task 'feat-own' exists \(open, and is no worker's with a name\); give another --name/);
	const record = readRecord(root, 'why-slow', base)!;
	putRecord(root, { ...record, header: { ...record.header, status: 'closed', closed: '2026-12-14' } }, base);
	assert.match(await says(args()), /Task 'why-slow' exists \(closed\); give another --name/);
	assert.deepEqual(calls.filter(([kind, , , role]) => kind === 'start' && role === 'worker').length, 1, 'feat-own alone started');
});

test('a start that the host refused, and one whose session ended, run again with the same Task', async () => {
	const { base, infra, main, repo, host, sessions } = ownMachine();
	const failed = await worker(infra, main, args(), { ...host, start: () => { throw new Error('the core is down'); } });
	assert.match(failed.error ?? '', /^booster could not start the worker session: the core is down\. Task why-slow stays open, so the same command can run again$/);
	assert.equal(readRecord(repo.main, 'why-slow', base)?.header.session, undefined, 'no session has it yet');
	const again = await worker(infra, inSession(base, 'i2'), args(), host);
	assert.equal(again.error, undefined);
	assert.match(again.out, /^Task why-slow exists from an earlier start: using it, with the goal and the Done when line it has$/m);
	const first = readRecord(repo.main, 'why-slow', base)!.header;
	assert.deepEqual([first.starter, first.session], [named('i2'), named('new3')], 'the result goes to the session that starts it now');
	end(sessions, 'new3');
	assert.equal((await worker(infra, main, args(), host)).error, undefined);
	assert.deepEqual(readRecord(repo.main, 'why-slow', base)?.header.session, named(sessions.at(-1)!.id));
});

test('two of them, an orchestrator and the main session in one checkout each keep their own Task, also after a /clear, a compaction and whatever else they write', async () => {
	const { base, root, workers, host, main, infra, sessions } = await started('one', 'two');
	await orchestrator(infra, main, ['--name', 'both', 'Both', '--done-when', 'it works'], host);
	const orchestrating = agentEnv(base, sessions.at(-1)!.id, 'orchestrator');
	// The checkout is on a branch whose open Task is of another session.
	git(root, 'checkout', '-q', '-b', 'feat/here');
	await cli(host, root, main, ['task', 'start', 'Work here', '--done-when', 'it is there']);
	const taskOf = async (env: NodeJS.ProcessEnv) => /^Task (\S+):/.exec((await cli(host, root, env, ['task', 'show', '--handoff'])).out)?.[1];
	const modules = modulesOf(host);
	for (const { env, task } of workers) {
		assert.equal(await taskOf(env), task);
		assert.match((await cli(host, root, env, ['section', 'close', `first of ${task}`], '**Done:** x\n**Decisions:** y\n**Next:** The next of it.\n')).out, new RegExp(`recorded in .*/${task}\\.md$`));
		const context = handlerContext(root, env);
		const event = (more: object) => ({ harness: 'fake', cwd: root, sessionId: `s-${task}`, ...more }) as CoreEvent;
		const startup = await dispatch(event({ name: 'session.start', source: 'resume' }), modules, context);
		assert.match(startup.notice.join('\n'), new RegExp(`Task ${task} open in this session`));
		assert.ok(startup.context.join('\n').includes(NAMED_WORKER_LINE));
		const cleared = await dispatch(event({ name: 'session.start', source: 'clear' }), modules, context);
		assert.match(cleared.notice.join('\n'), new RegExp(`^kalfa: .*\nkalfa: Task ${task}: Find what is slow\n`));
		assert.match(cleared.context.join('\n'), new RegExp(`Any other first prompt is about this Task too \\(the Operator's word\\): read the Handoff first \\(kalfa planner task show --handoff --task ${task}\\)`), 'their answer can come first');
		assert.ok(cleared.context.join('\n').includes(NAMED_WORKER_LINE), 'it still knows that the checkout is not its own');
		const goesOn = await dispatch(event({ name: 'prompt.submit', prompt: continuePrompt(task, root) }), modules, context);
		assert.match(goesOn.context.join('\n'), new RegExp(`^The Operator continues Task ${task}\\.[\\s\\S]*\nNext: The next of it\\.$`));
		const compacted = await dispatch(event({ name: 'session.start', source: 'compact' }), modules, context);
		assert.match(compacted.context.join('\n'), new RegExp(`Continue the Task from its record \\(kalfa planner task show --handoff --task ${task}\\)`));
	}
	const [one, two] = workers as [typeof workers[0], typeof workers[0]];
	for (const task of ['two', 'both', 'feat-here']) assert.equal((await cli(host, root, one.env, ['section', 'close', 'a note', '--task', task], '**Done:** x\n')).error, undefined);
	assert.deepEqual([await taskOf(one.env), await taskOf(two.env), await taskOf(orchestrating), await taskOf(main)], ['one', 'two', 'both', 'feat-here']);
	assert.deepEqual([readRecord(root, 'two', base)?.header.session, readRecord(root, 'both', base)?.header.session?.id], [named(two.id), sessions.at(-1)!.id], 'a note makes nobody the session of the Task');
});

test('a worker on a branch that writes to the Task of one with a name keeps its own; a lost line comes back from its own Task alone', async () => {
	const { base, root, own, infra, main, host, worktree, sessions } = await started();
	assert.equal((await worker(infra, main, ownArgs(), host)).error, undefined);
	const onBranch = agentEnv(base, sessions.at(-1)!.id, 'worker');
	await cli(host, worktree, onBranch, ['section', 'close', 'a note', '--task', own.task], '**Done:** x\n');
	assert.match((await cli(host, worktree, onBranch, ['task', 'show', '--handoff'])).out, /^Task feat-own: /);
	assert.deepEqual(readRecord(root, own.task, base)?.header.session, named(own.id));

	const lost = { ...own.env, XDG_CACHE_HOME: join(base.HOME!, 'empty') };
	const none = /this worker session has no Task in this repository; run the command in its main checkout, or name the Task with --task <id>/;
	assert.match((await cli(host, root, lost, ['task', 'show'])).error ?? '', none, "not the Task of the checkout's branch");
	await cli(host, root, lost, ['section', 'close', 'found', '--task', own.task], '**Done:** x\n');
	assert.match((await cli(host, root, lost, ['task', 'show', '--handoff'])).out, /^Task why-slow: /);
	assert.match((await cli(host, infra, own.env, ['task', 'show'])).error ?? '', none, 'and in another repository it has none');
	// A line whose record is gone names no Task.
	writeLine(lost, named(own.id), { task: 'gone', repo: root });
	assert.match((await cli(host, root, lost, ['task', 'show'])).error ?? '', /no Task Record '(main|master)'/);
});

test('its close brings the answer to the session that started it and ends its session; one whose Done when does not hold stays open', async () => {
	const { base, root, own, host, calls } = await started();
	const closed = await cli(host, root, own.env, ['task', 'close'], '**Done when:** holds — the build runs twice\n');
	assert.equal(closed.error, undefined);
	assert.match(closed.out, /^the result of Task why-slow waits for session i1: booster types it there .*\nThis worker session closes once your turn has ended: do the Cleanup of the Task in this turn, and start no new work\.$/m);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', 'i1'], ['finish', own.id]]);
	assert.match(calls[0]![2]!, /^kalfa worker result [0-9a-f]{8}: Task why-slow closed, Done when holds: Find what is slow\. Read its record \([^)]*\), see that it answers the goal, without doing the work again, and tell the Operator in a few lines\. /);
	assert.deepEqual(calls[1]!.slice(2), [own.task, 'the build runs twice']);
	assert.match(waitingResults(base)[0]!.text, /^Task why-slow closed by its worker: Find what is slow\n/);
	assert.match((await cli(host, root, own.env, ['task', 'reconciled'])).out, /^Task why-slow reconciled/, 'the Cleanup runs in the same turn, still with no --task');
	assert.deepEqual(readRecord(root, own.task, base)?.header.session, named(own.id), 'the record names it after the close too');

	const open = await started();
	const notMet = await cli(open.host, open.root, open.own.env, ['task', 'close'], '**Done when:** not met — the log is gone\n');
	assert.doesNotMatch(notMet.out, /closes once your turn/);
	assert.deepEqual(open.calls.map((c) => c.slice(0, 2)), [['prompt', 'i1']]);
});

test('an orchestrator lists it as a part, and its result comes there as a prompt', async () => {
	const { base, infra, main, repo, host, calls, sessions } = ownMachine();
	await orchestrator(infra, main, ['--name', 'both', 'Both', '--done-when', 'it works'], host);
	const id = sessions.at(-1)!.id;
	const env = agentEnv(base, id, 'orchestrator');
	const gave = await worker(repo.main, env, args(), host);
	assert.match(gave.out, /\nTask both lists it as a part\.$/);
	assert.deepEqual(readRecord(repo.main, 'both', base)?.header.parts, [{ task: 'why-slow' }]);
	assert.match((await cli(host, repo.main, env, ['task', 'show', '--handoff'])).out, /^- Task why-slow \(open\): Find what is slow$/m);
	const own = sessions.at(-1)!.id;
	calls.length = 0;
	await cli(host, repo.main, agentEnv(base, own, 'worker'), ['task', 'close'], '**Done when:** holds — found\n');
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', id], ['finish', own]]);
	assert.match(calls[0]![2]!, /^kalfa worker result: Task why-slow closed \(Done when holds\)/);
});

test('a request session gives the work of its thread to one, which the thread notes; its close notes the result there', async () => {
	const { base, app, infra, repo, host, calls, sessions } = ownMachine();
	const id = 'why-is-it-slow';
	sessions.push({ id: 'r1', dir: repo.main, agent: 'infra', role: 'request' });
	const receiver = agentEnv(base, 'r1', 'request');
	await request(app, inSession(base, 'w1'), ['new', '--to', 'infra', '--summary', 'Why is it slow'], 'x', host as AgentHost);
	await request(infra, receiver, ['take', id], '', host);
	calls.length = 0;
	const work = ['Find it', '--done-when', 'it is found'];
	assert.match((await request(infra, receiver, ['worker', id, '--name', 'x', '--branch', 'feat/x', ...work], '', host)).error ?? '', /--name starts a worker with no branch/);
	const gave = await request(infra, receiver, ['worker', id, '--name', 'why-slow', ...work], '', host);
	assert.equal(gave.error, undefined);
	assert.deepEqual(calls, [['start', repo.main, 'infra', 'worker', namedWorkerPrompt('infra', { thread: id }, 'why-slow')]]);
	const { header } = readRecord(repo.main, 'why-slow', base)!;
	const own = sessions.at(-1)!.id;
	assert.deepEqual([header.thread, header.starter, header.branch, header.session], [id, undefined, undefined, named(own)]);
	const last = () => readThread([memoryHome(base)], id).messages.at(-1)?.text ?? '';
	assert.equal(last(), `Worker session ${own} on Task why-slow: Find it\nDone when: it is found\nRepository github.com/o/infra, in its main checkout, with no branch: it changes no file there.`);
	assert.match((await worker(infra, agentEnv(base, 'i1', 'main'), args(), host)).error ?? '', /Task 'why-slow' exists \(open, for thread why-is-it-slow\); give another --name/);
	calls.length = 0;
	const closed = await cli(host, repo.main, agentEnv(base, own, 'worker'), ['task', 'close'], '**Done when:** holds — the disk is full\n');
	assert.match(closed.out, /^Task why-slow's close is noted in request thread why-is-it-slow\.$/m);
	assert.match(last(), /^Task why-slow closed by its worker, in .*\/proj\.\nDone when: holds — the disk is full$/);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', 'r1'], ['finish', own]]);
});
