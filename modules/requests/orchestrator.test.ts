// An orchestrator session against a fake host (ADR 0005): who starts one, how it
// finds its own Task in a checkout it shares, its parts and their state, the
// results it gets, and its close.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sectionCommand, taskCommand } from '../../src/cli/commands/task.ts';
import { type AgentHost, boosterAgentHost, isAgentPrompt, UnknownRole } from '../../src/core/agent-host.ts';
import { continuePrompt } from '../../src/core/continue-word.ts';
import { isOperatorHostSession } from '../../src/core/delegation.ts';
import { dispatch } from '../../src/core/dispatcher.ts';
import { KalfaError } from '../../src/core/errors.ts';
import type { CoreEvent } from '../../src/core/events.ts';
import { readLine, writeLine } from '../../src/core/line-of-work.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { memoryHome } from '../../src/core/memory/homes.ts';
import type { WorkPart } from '../../src/core/task-record.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { waitingResults } from '../../src/core/waiting-results.ts';
import { coreModule } from '../../src/modules/core.ts';
import { partsOf } from '../../src/modules/parts.ts';
import { fakeAdapter, registry } from '../../test/fakes.ts';
import { captureIo, gitRepo, otherNames } from '../../test/helpers.ts';
import { end, handlerContext, inSession, named, orchestrator, ownArgs, ownMachine, promptsOf, request, worker } from '../../test/request-fixtures.ts';
import { cloned, git } from '../../test/space-fixtures.ts';
import { putRecord } from '../../test/task-fixtures.ts';
import { DELEGATE_LINE, mainSessionLine, orchestratorSessionLine, sessionStartHandler, taskCloseHandler } from './handlers.ts';
import { orchestratorPrompt } from './orchestrator.ts';
import { readThread, threadPath } from './threads.ts';

const args = (name = 'both-tools', ...more: string[]) => ['--name', name, ...more, 'Change', 'both tools', '--done-when', 'both are merged and work together'];

const agentEnv = (base: NodeJS.ProcessEnv, id: string, role: string, agent = 'infra'): NodeJS.ProcessEnv => ({ ...inSession(base, id), KALFA_AGENT: agent, KALFA_AGENT_ROLE: role });

/** The modules of a session on this machine, with the fake host. */
const modulesOf = (host: AgentHost) => registry(coreModule, { name: 'requests', handlers: { 'session.start': sessionStartHandler(() => host), 'task.close': taskCloseHandler(() => host) } });

/** `kalfa task …` or `kalfa section …` in `cwd`. */
async function cli(host: AgentHost, cwd: string, env: NodeJS.ProcessEnv, argv: string[], stdin = '') {
	const io = captureIo(cwd, env, stdin);
	const [name, ...rest] = argv;
	const command = (name === 'section' ? sectionCommand : taskCommand)(new Map([['fake', fakeAdapter]]), modulesOf(host));
	try {
		return { code: await command.run(rest, io), out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: undefined as string | undefined };
	} catch (error) {
		if (error instanceof KalfaError) return { code: 1, out: io.stdout.join('\n'), err: '', error: error.message };
		throw error;
	}
}

/** The main session i1 of Agent infra has started an orchestrator per name; each is a live session with an environment of its own. */
async function started(...names: string[]) {
	const setup = ownMachine();
	const orchestrators = [];
	for (const name of names.length ? names : ['both-tools']) {
		const { out, error } = await orchestrator(setup.infra, setup.main, args(name), setup.host);
		assert.equal(error, undefined);
		const id = setup.sessions.at(-1)!.id;
		orchestrators.push({ id, out, task: name, env: agentEnv(setup.base, id, 'orchestrator') });
	}
	const prompts = promptsOf(setup.calls);
	setup.calls.length = 0;
	return { ...setup, root: setup.repo.main, prompts, orchestrators, own: orchestrators[0]! };
}

test('a main session, and one with no role, starts an orchestrator in the main checkout: its Task with the starter, its session, no branch and no part yet', async () => {
	for (const starter of ['i1', 'i2']) {
		const { base, infra, main, repo, host, calls, sessions } = ownMachine();
		const { out, error } = await orchestrator(infra, starter === 'i1' ? main : inSession(base, 'i2'), args(), host);
		assert.equal(error, undefined);
		assert.match(out, /^Task both-tools started: .*both-tools\.md$/m);
		assert.match(out, /^Started orchestrator session new3 of Agent infra in .*\/proj on Task both-tools\.$/m);
		assert.match(out, /Its Task close tells this session the result, as a later prompt: do not wait in this turn\.$/m);
		const ref = named(starter);
		assert.deepEqual(calls, [['start', repo.main, 'infra', 'orchestrator', orchestratorPrompt('infra', ref, 'both-tools')]]);
		assert.ok(promptsOf(calls).every((p) => isAgentPrompt(p) && !p.includes('\n')), 'the host types it, and the idle guard lets it pass');
		const { header } = readRecord(repo.main, 'both-tools', base)!;
		assert.deepEqual([header.goal, header['done-when'], header.starter, header.parts, header.branch, header.status], ['Change both tools', 'both are merged and work together', ref, [], undefined, 'open']);
		assert.deepEqual(header.session, named('new3'));
		const line = readLine(base, named('new3'));
		assert.deepEqual([line?.task, line?.repo], ['both-tools', repo.main]);
		assert.equal(isOperatorHostSession(sessions.at(-1)!, base), false, 'results and answers reach it as typed prompts');
	}
});

test('any other session is refused, and so is a start whose close could not report', async () => {
	const { base, infra, repo, host, main, calls } = ownMachine();
	const free = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	const operators = /only a session the Operator talks to starts an orchestrator: an Agent's main session, or one with no role in the Agent's repository/;
	const cases: [string, NodeJS.ProcessEnv, string[], AgentHost | undefined, RegExp][] = [
		...['worker', 'request', 'orchestrator'].map((role): [string, NodeJS.ProcessEnv, string[], AgentHost, RegExp] => [infra, { ...main, KALFA_AGENT_ROLE: role }, args(), host, new RegExp(`${operators.source}; the role of this one is ${role}$`)]),
		[infra, main, args(), undefined, /an orchestrator session needs a session host with Agents \(booster\)/],
		[infra, { ...base, KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' }, args(), host, new RegExp(`${operators.source}, that booster runs$`)],
		[free, { ...inSession(base, 'i2'), KALFA_AGENT: 'infra' }, args(), host, operators],
		[free, inSession(base, 'i2'), args(), host, /this session has no Agent/],
		[infra, main, ['--name', 'x', 'No finish line'], host, /give --name <name> "<goal>" --done-when "<finish line>"/],
		[infra, main, args('both-tools', '--plan', 'docs/none.md'), host, /--plan: no file 'docs\/none\.md'/],
		[infra, main, args('/'), host, /--name '\/' names no Task/],
		[infra, main, args(), { ...host, folderOf: () => undefined }, /github\.com\/o\/infra is not in booster's Project list/],
	];
	for (const [cwd, env, argv, h, says] of cases) assert.match((await orchestrator(cwd, env, argv, h)).error ?? '', says, says.source);
	assert.deepEqual(calls, []);
	assert.equal(existsSync(join(repo.main, '.kalfa/tasks')), false, 'a refused start leaves no Task');
});

test('an orchestrator finds its Task when the Project list has the repository by another name', async () => {
	for (const nameOf of otherNames) {
		const { base, infra, main, repo, host, calls } = ownMachine();
		const named = nameOf(repo.main);
		assert.equal((await orchestrator(infra, main, args(), { ...host, folderOf: () => named })).error, undefined);
		assert.equal(calls[0]?.[1], repo.main, named);
		const { out, error } = await cli(host, repo.main, agentEnv(base, 'new3', 'orchestrator'), ['task', 'show', '--handoff']);
		assert.equal(error, undefined, named);
		assert.match(out, /^Task both-tools: Change both tools /m);
	}
});

test('a Plan page goes in the Task; a main session outside every repository starts it in the store', async () => {
	const { base, main, repo, host } = ownMachine();
	writeFileSync(join(repo.main, 'plan.md'), '---\ntitle: P\ntype: plan\nstatus: active\n---\n\n- [ ] **Step** one.\n');
	assert.equal((await orchestrator('/', main, args('planned', '--plan', 'plan.md'), host)).error, undefined);
	assert.equal(readRecord(repo.main, 'planned', base)?.header.plan, 'plan.md');
});

test('a name that another Task or a branch has is refused, and a worker takes over no orchestrator\'s Task', async () => {
	const { infra, main, host, root, base } = await started('both-tools');
	git(root, 'branch', 'feat/mine');
	assert.match((await orchestrator(infra, main, args('feat-mine'), host)).error ?? '', /--name feat-mine: the branch feat\/mine has the Task of that name, so its sessions would write in the orchestrator's; give another --name/);
	assert.equal((await worker(infra, main, ownArgs(), host)).error, undefined);
	assert.match((await orchestrator(infra, main, args('feat-own'), host)).error ?? '', /Task 'feat-own' exists \(open, and is no orchestrator's\); give another --name/);
	assert.match((await worker(infra, main, ownArgs('both-tools'), host)).error ?? '', /Task 'both-tools' exists \(open\); name another branch/);
	assert.match((await orchestrator(infra, main, args(), host)).error ?? '', /orchestrator session new3 already works on Task both-tools; give another --name/);

	// Its session was closed by the Operator: the same command starts another one on the same Task.
	const record = readRecord(root, 'both-tools', base)!;
	putRecord(root, { ...record, header: { ...record.header, parts: [{ thread: 'x' }] } }, base);
	const gone = { ...host, sessions: () => host.sessions().filter((s) => s.role !== 'orchestrator') };
	assert.match((await orchestrator(infra, main, args(), gone)).out, /^Task both-tools exists from an earlier start: using it/m);
	assert.deepEqual(readRecord(root, 'both-tools', base)?.header.parts, [{ thread: 'x' }], 'with the parts it has');
	const second = named(host.sessions().at(-1)!.id);
	assert.notEqual(second.id, record.header.session?.id);
	assert.equal(readLine(base, second)?.task, 'both-tools');
	assert.deepEqual(readRecord(root, 'both-tools', base)?.header.session, second, 'the Task is the new session\'s now');
});

test('a host older than the role: the command says so, the Task stays, and the same command runs again', async () => {
	const { base, infra, repo, host, calls, main } = ownMachine();
	const refuses = (stderr: string) => boosterAgentHost(() => { throw Object.assign(new Error(`Command failed: booster new …\n${stderr}`), { status: 1, stderr }); });
	const older = refuses('2026/12/13 11:49:39 bad kalfa Agent: "orchestrator" is not a role: main, request, worker\n');
	assert.throws(() => older.start('/r', 'infra', 'orchestrator', 'p'), UnknownRole);
	const refused = await orchestrator(infra, main, args(), { ...host, start: older.start });
	assert.equal(
		refused.error,
		'this booster cannot start an orchestrator session: it is older than that role (booster new: bad kalfa Agent: "orchestrator" is not a role: main, request, worker). Task both-tools stays open, so the same command can run again once a newer booster runs. Until then this session starts the parts itself, with kalfa worker and kalfa request new',
	);
	const down = refuses('2026/12/13 11:49:39 no booster core is running\n');
	assert.throws(() => down.start('/r', 'infra', 'worker', 'p'), (error) => error instanceof KalfaError && !(error instanceof UnknownRole) && error.message === 'booster new: no booster core is running');
	assert.match((await orchestrator(infra, main, args(), { ...host, start: down.start })).error ?? '', /^booster could not start the orchestrator session: booster new: no booster core is running\. Task both-tools stays open, so the same command can run again$/);
	assert.equal(calls.length, 0);
	assert.equal(readRecord(repo.main, 'both-tools', base)?.header.session, undefined, 'no session has it yet');

	// Later, with a newer booster, from another session: the result goes to the one that starts it now.
	const again = await orchestrator(infra, inSession(base, 'i2'), args(), host);
	assert.equal(again.error, undefined);
	assert.match(again.out, /^Task both-tools exists from an earlier start: using it, with the goal and the Done when line it has$/m);
	const { starter, session } = readRecord(repo.main, 'both-tools', base)!.header;
	assert.deepEqual([starter, session], [named('i2'), named('new3')]);
	assert.deepEqual(calls.map((c) => c.slice(0, 4)), [['start', repo.main, 'infra', 'orchestrator']]);
});

test('its worker and its request become parts of its Task, once each, with the state read from their own records', async () => {
	const { base, root, own, host, infra, tools, sessions } = await started();
	const states = () => partsOf(readRecord(root, own.task, base)!, root, base);
	const handoff = async () => (await cli(host, root, own.env, ['task', 'show', '--handoff'])).out;
	assert.match(await handoff(), /^Parts: none started yet$/m);

	const gave = await worker(root, own.env, ownArgs(), host);
	assert.equal(gave.error, undefined);
	assert.match(gave.out, /^Its Task close tells this session the result, as a later prompt: do not wait in this turn\.\nTask both-tools lists it as a part\.$/m);
	const asked = await request(root, own.env, ['new', '--to', 'tools', '--summary', 'Read the new field'], 'What: …', host);
	assert.match(asked.out, /^Task both-tools lists it as a part\.$/m);
	assert.deepEqual(readRecord(root, own.task, base)?.header.parts, [{ task: 'feat-own' }, { thread: 'read-the-new-field' }], 'names only, so no state can go stale');
	assert.equal(readThread([memoryHome(base)], 'read-the-new-field').hops, 1, 'each request of an orchestrator is the first of its chain');
	assert.deepEqual(states(), [
		{ kind: 'task', id: 'feat-own', status: 'open', title: 'Make my change', verdict: undefined, next: undefined },
		{ kind: 'thread', id: 'read-the-new-field', status: 'open', title: 'Read the new field', to: 'tools', waits: undefined },
	]);

	// Both move on in their own records; nothing writes the orchestrator's.
	const before = readFileSync(readRecord(root, own.task, base)!.path, 'utf8');
	const record = readRecord(root, 'feat-own', base)!;
	putRecord(root, { ...record, header: { ...record.header, status: 'closed', closed: '2026-12-13' }, close: new Map([['Done when', 'not met — the API is missing'], ['Next', 'The API first.']]) }, base);
	await request(tools, agentEnv(base, 't1', 'request', 'tools'), ['take', 'read-the-new-field'], '', host);
	assert.match(
		await handoff(),
		/\nParts, each with its state from its own record now \([^)]*\):\n- Task feat-own \(closed, Done when not met\): Make my change\n {2}Next: The API first\.\n- Request read-the-new-field to Agent tools \(taken\): Read the new field\n/,
	);
	assert.equal(readFileSync(readRecord(root, own.task, base)!.path, 'utf8'), before);
	const json = JSON.parse((await cli(host, root, own.env, ['task', 'show', '--json'])).out).task;
	assert.deepEqual(json.parts, [
		{ kind: 'task', id: 'feat-own', status: 'closed', title: 'Make my change', verdict: 'not met', next: 'The API first.' },
		{ kind: 'thread', id: 'read-the-new-field', status: 'taken', title: 'Read the new field', to: 'tools' },
	]);

	// A worker that stopped is started again on its Task: the same part.
	const again = readRecord(root, 'feat-own', base)!;
	putRecord(root, { ...again, header: { ...again.header, status: 'open', closed: undefined }, close: undefined }, base);
	end(sessions, sessions.find((s) => s.role === 'worker')!.id);
	assert.match((await worker(root, own.env, ownArgs(), host)).out, /lists it as a part/);
	assert.equal(readRecord(root, own.task, base)?.header.parts?.length, 2);

	// A worker of a session that is no orchestrator is no part of anything, and its Task has no parts.
	const plain = await worker(infra, agentEnv(base, 'i1', 'main'), ownArgs('feat/plain'), host);
	assert.doesNotMatch(plain.out, /lists it as a part/);
	assert.equal(JSON.parse((await cli(host, root, base, ['task', 'show', '--json', '--task', 'feat-plain'])).out).task.parts, undefined);
});

test('a part whose record cannot be read is named as such, and the rest still shows', async () => {
	const { base, root, own, host } = await started();
	await worker(root, own.env, ownArgs(), host);
	for (const summary of ['Gone', 'Broken', 'Fine']) await request(root, own.env, ['new', '--to', 'tools', '--summary', summary], 'x', host);
	rmSync(readRecord(root, 'feat-own', base)!.path);
	rmSync(threadPath(memoryHome(base), 'gone'));
	writeFileSync(threadPath(memoryHome(base), 'broken'), 'schema: 1\nsummary: [\n');
	const { out, code } = await cli(host, root, own.env, ['task', 'show', '--handoff']);
	assert.equal(code, 0);
	assert.match(out, /^- Task feat-own: its record cannot be read \(no Task Record in .*\/proj\)$/m);
	assert.match(out, /^- Request gone: its record cannot be read \(no request thread 'gone' .*\)$/m);
	assert.match(out, /^- Request broken: its record cannot be read \(.*not valid YAML.*\)$/m);
	assert.match(out, /^- Request fine to Agent tools \(open\): Fine$/m);
	assert.match(out, /^Next: not recorded$/m);
	const { parts } = JSON.parse((await cli(host, root, own.env, ['task', 'show', '--json'])).out).task;
	assert.deepEqual(parts.map((p: { id: string; status?: string; problem?: string }) => [p.id, p.status, !!p.problem]), [['feat-own', undefined, true], ['gone', undefined, true], ['broken', undefined, true], ['fine', 'open', false]]);
});

test("a worker whose record is in another checkout than the orchestrator's Task is a part that names it", async () => {
	const setup = await started();
	const other = { repo: cloned({}, 'app') };
	const host = { ...setup.host, folderOf: (key: string) => (['github.com/o/app', projectKey(other.repo.main)].includes(key) ? other.repo.main : setup.host.folderOf(key)) };
	const env = { ...setup.own.env, KALFA_AGENT: 'work' };
	assert.equal((await worker(setup.root, env, ownArgs('feat/app'), host)).error, undefined);
	const record = readRecord(setup.root, setup.own.task, setup.base)!;
	assert.deepEqual(record.header.parts, [{ task: 'feat-app', project: projectKey(other.repo.main) }], 'by its project key, since a folder is one machine\'s');
	const statusOf = (parts: WorkPart[], hostOf: () => AgentHost | undefined = () => host) => partsOf({ ...record, header: { ...record.header, parts } }, setup.root, setup.base, hostOf)?.map(({ status, problem }) => status ?? problem);
	assert.deepEqual(statusOf(record.header.parts!), ['open']);
	assert.deepEqual(statusOf([{ task: 'feat-app', repo: other.repo.main }]), ['open'], 'a part from before names the folder');
	assert.deepEqual(statusOf([{ task: 'feat-app', project: 'github.com/o/lib' }]), ["it is not in the layer of github.com/o/lib, and this machine's session host has no folder of that project"]);
});

test("a worker's result and a request's question and answer reach it as prompts that pass the idle guard", async () => {
	const { base, root, own, host, calls, sessions, tools, repo } = await started();
	await worker(root, own.env, ownArgs(), host);
	const workerId = sessions.at(-1)!.id;
	await request(root, own.env, ['new', '--to', 'tools', '--summary', 'A field'], 'x', host);
	calls.length = 0;

	const tree = join(repo.dir, 'proj.worktrees', 'feat-own');
	const closed = await cli(host, tree, agentEnv(base, workerId, 'worker'), ['task', 'close'], '**Done when:** holds — merged as abc123\n');
	assert.equal(closed.error, undefined);
	assert.match(closed.out, new RegExp(`^told session ${own.id}, which started this work, of the result\nThis worker session closes once your turn has ended`, 'm'));
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', own.id], ['finish', workerId]]);
	assert.match(calls[0]![2]!, /^kalfa worker result: Task feat-own closed \(Done when holds\): Make my change\. .*check its proof, then go on with the parts that waited for it, or give what is left to another worker\.$/);

	const receiver = agentEnv(base, 't1', 'request', 'tools');
	sessions.push({ id: 't1', dir: tools, agent: 'tools', role: 'request' });
	await request(tools, receiver, ['take', 'a-field'], '', host);
	calls.length = 0;
	await request(tools, receiver, ['ask', 'a-field'], 'Which name?', host);
	await request(root, own.env, ['reply', 'a-field'], 'parts.', host);
	await request(tools, receiver, ['answer', 'a-field'], 'Merged as def456.', host);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', own.id], ['prompt', 't1'], ['prompt', own.id]]);
	assert.ok(promptsOf(calls).every(isAgentPrompt));
	await request(root, own.env, ['done', 'a-field'], '', host);
	assert.deepEqual(waitingResults(base), [], 'nothing waits for it: it ended the thread itself, and the result came as a prompt');
});

test('two orchestrators in one checkout each find their own Task with no --task, also after a Reset and whatever else they write', async () => {
	const { base, root, orchestrators, host, main, calls } = await started('one', 'two');
	const section = (title: string) => ['section', 'close', title];
	for (const { env, task } of orchestrators) {
		assert.match((await cli(host, root, env, section(`first of ${task}`), '**Done:** x\n**Decisions:** y\n**Next:** The next of it.\n')).out, new RegExp(`recorded in .*/${task}\\.md$`));
		const modules = modulesOf(host);
		const context = handlerContext(root, env);
		const event = (more: object) => ({ harness: 'fake', cwd: root, sessionId: `s-${task}`, ...more }) as CoreEvent;

		const cleared = await dispatch(event({ name: 'session.start', source: 'clear' }), modules, context);
		assert.match(cleared.notice.join('\n'), new RegExp(`^kalfa: .*\nkalfa: Task ${task}: Change both tools\n`));
		assert.match(cleared.context.join('\n'), new RegExp(`Any other first prompt is about this Task too .*: read the Handoff first \\(kalfa task show --handoff --task ${task}\\)`), 'a result can come before the continue word');
		const goesOn = await dispatch(event({ name: 'prompt.submit', prompt: continuePrompt(task, root) }), modules, context);
		assert.match(goesOn.context.join('\n'), new RegExp(`^The Operator continues Task ${task}\\.[\\s\\S]*\nParts: none started yet\n[\\s\\S]*\nNext: The next of it\\.$`));

		const focus = await dispatch(event({ name: 'compact.before', trigger: 'auto' }), modules, context);
		assert.match(focus.context.join('\n'), new RegExp(`^This session works on kalfa Task ${task} `));
		const after = await dispatch(event({ name: 'compact.after', trigger: 'auto', summary: 'All of it.' }), modules, context);
		assert.match(after.notice.join('\n'), new RegExp(`checkpoint of Task ${task} saved`));
		const compacted = await dispatch(event({ name: 'session.start', source: 'compact' }), modules, context);
		assert.match(compacted.context.join('\n'), new RegExp(`Continue the Task from its record \\(kalfa task show --handoff --task ${task}\\)`));
		assert.match((await dispatch(event({ name: 'session.start', source: 'startup' }), modules, context)).notice.join('\n'), new RegExp(`Task ${task} open in this session`));
	}

	// One closes the Task of a worker that stopped: its own Task stays the one it works on, and its session stays open.
	const [one, two] = orchestrators as [typeof orchestrators[0], typeof orchestrators[0]];
	await worker(root, one.env, ownArgs(), host);
	const stopped = await cli(host, root, one.env, ['task', 'close', '--task', 'feat-own'], '**Done when:** holds — done another way\n');
	assert.doesNotMatch(stopped.out, /closes once your turn/);
	assert.match((await cli(host, root, one.env, ['task', 'show', '--handoff'])).out, /^Task one: /);
	assert.match((await cli(host, root, one.env, section('second'), '**Done:** x\n')).out, /one\.md$/);
	// Also one whose result goes to another session.
	await worker(root, main, ownArgs('feat/main'), host);
	calls.length = 0;
	const reported = await cli(host, root, one.env, ['task', 'close', '--task', 'feat-main'], '**Done when:** holds — done another way\n');
	assert.match(reported.out, /^the result of Task feat-main waits for session i1: booster types it there as a prompt of its own once that session is free$/m);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', 'i1']], 'only the close of its own Task ends an orchestrator');
	await cli(host, root, one.env, [...section('not its own'), '--task', 'two'], '**Done:** x\n');
	assert.match((await cli(host, root, one.env, ['task', 'show', '--handoff'])).out, /^Task one: /);

	// Every other session there has the Task of the branch, as before.
	git(root, 'checkout', '-q', '-b', 'feat/here');
	for (const env of [main, agentEnv(base, 'i9', 'request'), agentEnv(base, 'i8', 'worker'), inSession(base, 'i2'), base]) {
		assert.equal((await cli(host, root, env, ['task', 'show'])).error, "no Task Record 'feat-here'");
	}
	assert.match((await cli(host, root, two.env, ['task', 'show', '--handoff'])).out, /^Task two: /, 'a checkout on another branch changes nothing for it');
});

test('an orchestrator whose line of work is gone, or that runs elsewhere, is told so instead of the branch\'s Task, and a write with --task brings the line back', async () => {
	const { base, root, own, host, infra } = await started();
	const none = /this orchestrator session has no Task in this repository; run the command in its main checkout, or name the Task with --task <id>/;
	assert.match((await cli(host, infra, own.env, ['task', 'show'])).error ?? '', none);
	const lost = { ...own.env, XDG_CACHE_HOME: join(base.HOME!, 'empty') };
	assert.match((await cli(host, root, lost, ['task', 'show'])).error ?? '', none);
	assert.match((await worker(root, lost, ownArgs(), host)).error ?? '', /this orchestrator session has no Task to list the part in/);
	assert.equal(readRecord(root, 'feat-own', base), undefined, 'refused before the part starts');
	// A line on a Task that is no orchestrator's, such as a worker's, is none of its own either.
	assert.equal((await worker(root, own.env, ownArgs('feat/other'), host)).error, undefined);
	writeLine(lost, named(own.id), { task: 'feat-other', repo: root });
	assert.match((await cli(host, root, lost, ['task', 'show'])).error ?? '', none);
	// The record is from before it named its session: the write that brings the line back names it.
	const before = readRecord(root, own.task, base)!;
	putRecord(root, { ...before, header: { ...before.header, session: undefined } }, base);
	await cli(host, root, lost, ['section', 'close', 'found', '--task', own.task], '**Done:** x\n');
	assert.match((await cli(host, root, lost, ['task', 'show', '--handoff'])).out, /^Task both-tools: /);
	const record = readRecord(root, own.task, base)!;
	assert.deepEqual([record.header.session, record.sections.map((s) => s.title)], [named(own.id), ['found']]);
	assert.equal(readRecord(root, 'feat-other', base)?.header.session, undefined, "a worker's Task names none");
});

test('the JSON names the session that has an orchestrator\'s Task, open and closed, and none for any other Task, whoever writes it', async () => {
	const { root, host, orchestrators } = await started('one', 'two');
	const [one, two] = orchestrators as [typeof orchestrators[0], typeof orchestrators[0]];
	await worker(root, one.env, ownArgs(), host);
	const sessionsOf = async () => {
		const { tasks } = JSON.parse((await cli(host, root, one.env, ['task', 'list', '--json'])).out) as { tasks: { id: string }[] };
		return Object.fromEntries(tasks.map((task) => [task.id, 'session' in task ? task.session : 'no key']));
	};
	const expected = { 'feat-own': 'no key', one: named(one.id), two: named(two.id) };
	assert.deepEqual(await sessionsOf(), expected);

	// An orchestrator that writes to another one's Task, or to its worker's, does not become the session of it.
	for (const task of ['two', 'feat-own']) assert.equal((await cli(host, root, one.env, ['section', 'close', 'a note', '--task', task], '**Done:** x\n')).error, undefined);
	assert.equal((await cli(host, root, one.env, ['task', 'close'], '**Done when:** holds — merged\n')).error, undefined);
	assert.deepEqual(await sessionsOf(), expected);
	const shown = JSON.parse((await cli(host, root, two.env, ['task', 'show', '--json', '--task', 'one'])).out).task;
	assert.deepEqual([shown.status, shown.session], ['closed', expected.one]);
});

test('its close brings the result to the session that started it and ends its session; one whose Done when does not hold stays open', async () => {
	const { base, root, own, host, calls } = await started();
	const closed = await cli(host, root, own.env, ['task', 'close'], '**Done when:** holds — both merged, tested together\n');
	assert.equal(closed.error, undefined);
	assert.match(closed.out, /^the result of Task both-tools waits for session i1: booster types it there as a prompt of its own once that session is free\nThis orchestrator session closes once your turn has ended: do the Cleanup of the Task in this turn, and start no new work\.$/m);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', 'i1'], ['finish', own.id]]);
	assert.deepEqual(calls[1]!.slice(2), [own.task, 'both merged, tested together']);
	const [result] = waitingResults(base);
	assert.equal(result?.session?.id, 'i1');
	assert.match(result!.text, /^Task both-tools closed by its orchestrator: Change both tools\n {2}Done when: holds — both merged, tested together\n/);
	// The Cleanup runs in the same turn, still with no --task.
	assert.match((await cli(host, root, own.env, ['task', 'reconciled'])).out, /^Task both-tools reconciled/);
	assert.match((await worker(root, own.env, ownArgs(), host)).error ?? '', /Task both-tools of this orchestrator session is closed, so it starts no new part/);
	assert.match((await request(root, own.env, ['new', '--to', 'tools', '--summary', 'Late'], 'x', host)).error ?? '', /is closed, so it starts no new part/);

	const open = await started();
	const notMet = await cli(open.host, open.root, open.own.env, ['task', 'close'], '**Done when:** not met — the Operator stopped it\n');
	assert.doesNotMatch(notMet.out, /closes once your turn/);
	assert.deepEqual(open.calls.map((c) => c.slice(0, 2)), [['prompt', 'i1']]);
	assert.match(open.calls[0]![2]!, /^kalfa orchestrator result [0-9a-f]{8}: Task both-tools closed, Done when not met: /);
});

test('when the session that started it has ended, its result comes to the Agent\'s main session', async () => {
	const setup = ownMachine();
	assert.equal((await orchestrator(setup.infra, inSession(setup.base, 'i2'), args(), setup.host)).error, undefined);
	const id = setup.sessions.at(-1)!.id;
	end(setup.sessions, 'i2');
	const closed = await cli(setup.host, setup.repo.main, agentEnv(setup.base, id, 'orchestrator'), ['task', 'close'], '**Done when:** holds — merged\n');
	assert.match(closed.out, /waits for session i1, the main session of Agent infra \(no agent lives in session i2\): booster types it there/);
});

test('the session start gives an orchestrator its way of working and no list of threads; no other session start names the command', async () => {
	const { base, infra, host, root, own } = await started();
	await request(root, own.env, ['new', '--to', 'tools', '--summary', 'A field'], 'x', host);
	const start = { harness: 'fake', name: 'session.start', source: 'startup', sessionId: 's', cwd: infra } as CoreEvent;
	const contextFor = async (env: NodeJS.ProcessEnv) => (await sessionStartHandler(() => host)(start, handlerContext(infra, env)))?.context ?? '';
	const line = orchestratorSessionLine('infra');
	assert.equal(await contextFor(own.env), line);
	for (const says of [/changes no file itself/, /\(kalfa worker\)/, /\(kalfa request new\)/, /Ask the Operator in this session/, /The orchestrator skill says how/]) assert.match(line, says);
	for (const env of [agentEnv(base, 'i1', 'main'), inSession(base, 'i2'), agentEnv(base, 'i3', 'request'), agentEnv(base, 'i4', 'worker')]) {
		assert.doesNotMatch(await contextFor(env), /kalfa orchestrator|orchestrator session/, 'the session host may not know the role yet');
	}
	assert.equal(await contextFor(agentEnv(base, 'i1', 'main')), `${mainSessionLine('infra')}\n${DELEGATE_LINE}`);
});
