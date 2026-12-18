import assert from 'node:assert/strict';
import { utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { type AgentHost, boosterAgentHost, isAgentPrompt } from '../../src/core/agent-host.ts';
import { isOperatorHostSession } from '../../src/core/delegation.ts';
import { dispatch } from '../../src/core/dispatcher.ts';
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import { memoryHome } from '../../src/core/memory/homes.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { leaveResult, promptOfResult, resultsDir, waitingResults } from '../../src/core/waiting-results.ts';
import { registry } from '../../test/fakes.ts';
import { gitRepo } from '../../test/helpers.ts';
import { end, fakeHost, handlerContext, inSession, machine, named, orchestrator, ownArgs, ownClose, ownMachine, promptsOf, request, worker } from '../../test/request-fixtures.ts';
import { sessionStartHandler, taskCloseHandler } from './handlers.ts';
import { giveResults, leaveFor, promptHandler, RESULTS_LEAD } from './results.ts';
import { readThread } from './threads.ts';
import { resultPrompt } from './worker.ts';
import { putRecord } from '../../test/task-fixtures.ts';

interface PromptOptions {
	prompt?: string;
	/** The conversation, which a /clear changes. */
	session?: string;
	cap?: number;
	/** What the Core's handler gives for the same prompt. */
	core?: HandlerResult;
	subagent?: boolean;
	/** The harness got the output. */
	delivered?: boolean;
}

/** A prompt in the session with `env`, as `kalfa setup hook` runs it: the Dispatcher, then, once the harness has the output, what `given` takes away. */
async function promptIn(cwd: string, env: NodeJS.ProcessEnv, host: AgentHost | undefined, { prompt = 'What is open?', session = 'c1', cap, core, subagent, delivered = true }: PromptOptions = {}) {
	const modules = registry({ name: 'core', handlers: { 'prompt.submit': () => core } }, { name: 'agents', handlers: { 'prompt.submit': promptHandler(() => host) } });
	const event = { harness: 'fake', cwd, name: 'prompt.submit', prompt, sessionId: session, subagent } as CoreEvent;
	const result = await dispatch(event, modules, { ...handlerContext(cwd, env), contextCap: cap });
	if (delivered) for (const given of result.given) given();
	return { context: result.context.join('\n\n'), notice: result.notice.join('\n'), block: result.block, stop: result.stop };
}

const startIn = async (cwd: string, env: NodeJS.ProcessEnv, host: AgentHost, source = 'startup') =>
	sessionStartHandler(() => host)({ harness: 'fake', cwd, name: 'session.start', source, sessionId: 'c2' } as CoreEvent, handlerContext(cwd, env));

/** The main session of Agent infra with the id `id`. */
const mainOf = (base: NodeJS.ProcessEnv, id: string): NodeJS.ProcessEnv => ({ ...inSession(base, id), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' });

/** Leaves a result for session `id` of Agent infra. */
const leave = (env: NodeJS.ProcessEnv, id: string, text: string, at?: number) => leaveResult(env, { agent: 'infra', session: named(id), text }, at);

/** The prompts typed into the live session `id`, in order. */
const typedInto = (calls: readonly string[][], id: string) => calls.filter((c) => c[0] === 'prompt' && c[1] === id).map((c) => c[2]!);

const NOTHING = { context: '', notice: '', block: [], stop: [] };

test("a worker's result is typed into the free session that started it, after it is kept, and that prompt brings it once", async () => {
	for (const [doneWhen, verdict] of [['holds — merged as abc123', 'holds'], ['not met — the tests fail', 'not met']] as const) {
		const setup = ownMachine();
		const { closeIn, worker: own } = await ownClose(setup, setup.main, doneWhen);
		const { prompt } = setup.host;
		setup.host.prompt = (...args) => {
			assert.equal(waitingResults(setup.base).length, 1, 'a free session takes the prompt at once, so the result is kept first');
			prompt(...args);
		};
		assert.match((await closeIn(own))?.context ?? '', /^the result of Task feat-own waits for session i1: booster types it there as a prompt of its own once that session is free$/m);
		const [typed, ...more] = typedInto(setup.calls, 'i1');
		assert.deepEqual(more, []);
		assert.equal(
			typed,
			`kalfa worker result ${waitingResults(setup.base)[0]!.id}: Task feat-own closed, Done when ${verdict}: Make my change. Read its record (kalfa planner task show --handoff --task feat-own, in ${setup.repo.main}), check its proof once with a read-only command and tell the Operator in a few lines. Start the next step only where the Operator already approved it; otherwise ask. Then end the turn: the Operator did not start it, and waits while it runs.`,
		);
		assert.ok(isAgentPrompt(typed!), 'the idle guard lets it pass');
		assert.deepEqual(setup.told, [], 'what the host types needs no notice');

		assert.deepEqual(await promptIn(setup.infra, setup.main, setup.host, { prompt: typed, delivered: false }), NOTHING);
		assert.equal(waitingResults(setup.base).length, 1, 'the hook ended before the harness had its output');
		assert.deepEqual(await promptIn(setup.infra, setup.main, setup.host, { prompt: typed }), NOTHING, 'the prompt says it all, so it passes with nothing beside it');
		assert.deepEqual(waitingResults(setup.base), []);
		assert.deepEqual(await promptIn(setup.infra, setup.main, setup.host), NOTHING, "the Operator's next prompt does not bring it again");
	}
});

test('a session in a turn, and one with unsent text, get the plain prompt that booster keeps, never one typed at once', async () => {
	// booster answers the same command by the state of the session; kalfa does not ask for it.
	for (const answer of ['', 'queued: the agent works\n', 'queued: unsent text stands in the input\n']) {
		const setup = ownMachine();
		const runs: string[][] = [];
		const real = boosterAgentHost((args) => {
			runs.push(args);
			return args[0] === 'list' ? JSON.stringify(setup.sessions.map(({ id, dir, agent, role, shell }) => ({ id, dir, kind: shell ? 'shell' : 'claude', kalfaAgent: agent, kalfaRole: role }))) : answer;
		});
		const { closeIn, worker: own, id } = await ownClose(setup, setup.main, 'holds — merged');
		Object.assign(setup.host, { ...real, folderOf: setup.host.folderOf });
		assert.match((await closeIn(own))?.context ?? '', /^the result of Task feat-own waits for session i1: booster types it there/m);
		const acts = runs.filter(([command]) => command !== 'list');
		assert.deepEqual(acts.map((args) => args.slice(0, 2)), [['prompt', 'i1'], ['close', '-idle']], 'the result goes out before the close');
		assert.equal(acts[0]!.length, 3, 'no flag: -now would type into the turn or beside the text');
		assert.match(acts[0]![2]!, /^kalfa worker result [0-9a-f]{8}: Task feat-own closed, /);
		assert.deepEqual(acts[1], ['close', '-idle', '-finished', 'feat-own', id, 'merged']);
	}
});

test("an Operator's prompt that comes before the queued one brings the result as background, and the late prompt starts no turn", async () => {
	const setup = ownMachine();
	const { closeIn, worker: own } = await ownClose(setup, setup.main, 'holds — merged as abc123');
	await closeIn(own);
	const [typed] = typedInto(setup.calls, 'i1');
	const first = await promptIn(setup.infra, setup.main, setup.host);
	assert.equal(
		first.context,
		[RESULTS_LEAD, '- Task feat-own closed by its worker: Make my change', '  Done when: holds — merged as abc123', `  Its record: kalfa planner task show --handoff --task feat-own, in ${setup.repo.main}`].join('\n'),
		'the record is named in the main checkout, since the worktree can be gone',
	);
	assert.equal(first.notice, 'kalfa: requests: 1 result given with this prompt');
	assert.match(RESULTS_LEAD, /Act on the prompt first\. Then read the record of each closed Task, check its proof once at most .* and tell the Operator of each/);
	const late = { ...NOTHING, stop: ['kalfa: Task feat-own closed: a prompt before this one brought the result already, so this one starts no second turn.'] };
	assert.deepEqual(await promptIn(setup.infra, setup.main, setup.host, { prompt: typed }), late, 'stopped, not blocked: a blocked text comes back into the input and holds the prompts that wait');
	assert.deepEqual(await promptIn(setup.infra, setup.main, setup.host), NOTHING, 'the session goes on as usual');
	assert.deepEqual(await promptIn(setup.infra, setup.main, setup.host, { prompt: 'kalfa worker result: Task x closed (Done when holds): y.' }), NOTHING, 'one that names no result, as an orchestrator gets it and an older kalfa typed it, is never late');
});

test('a late prompt leaves the other results, and a held one leaves its own', async () => {
	const { base, infra } = machine();
	const { host } = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }]);
	const main = mainOf(base, 'i1');
	const id = leave(base, 'i1', 'Task feat-own closed');
	assert.equal((await promptIn(infra, main, host, { prompt: promptOfResult('worker', 'deadbeef', 'Task feat-late closed, and so on') })).stop.length, 1);
	const typed = promptOfResult('worker', id, 'Task feat-own closed, and so on');
	assert.deepEqual((await promptIn(infra, main, host, { prompt: typed, core: { block: 'held' } })).block, ['held']);
	assert.deepEqual(waitingResults(base).map((r) => r.id), [id]);
});

test('a result that no prompt brings waits, and its close tells the host once, after it is kept, under the same Agent and session', async () => {
	for (const [doneWhen, verdict] of [['holds — merged as abc123', 'holds'], ['not met — the tests fail', 'not met']] as const) {
		const setup = ownMachine();
		const { closeIn, worker: own } = await ownClose(setup, setup.main, doneWhen);
		const { resultWaits } = setup.host;
		setup.host.prompt = boosterAgentHost(() => { throw Object.assign(new Error('Command failed'), { status: 1, stderr: '2026/12/13 11:49:39 32 prompts wait in the session already\n' }); }).prompt;
		setup.host.resultWaits = (...args) => {
			assert.equal(waitingResults(setup.base).length, 1, 'the result is kept first');
			resultWaits(...args);
		};
		assert.match((await closeIn(own))?.context ?? '', /^the result of Task feat-own waits for session i1: its next prompt brings it \(booster prompt: 32 prompts wait in the session already\)$/m);
		assert.deepEqual(setup.told, [['infra', 'i1', `Task feat-own closed, Done when ${verdict}: Make my change`]]);
		const [kept] = waitingResults(setup.base);
		assert.deepEqual([kept!.agent, kept!.session?.id], setup.told[0]!.slice(0, 2));
		await promptIn(setup.infra, setup.main, setup.host);
		assert.equal(setup.told.length, 1, 'the prompt that brings it tells nothing');
	}

	// A session that has ended, or that another host runs: the host finds the Agent's main session itself.
	const ended = ownMachine();
	const { closeIn, worker: own } = await ownClose(ended, inSession(ended.base, 'i2'), 'holds — merged');
	end(ended.sessions, 'i2');
	end(ended.sessions, 'i1');
	await closeIn(own);
	assert.deepEqual(promptsOf(ended.calls), [], 'no session lives to get a prompt, and none is started for it');
	assert.deepEqual(ended.told.map((t) => t.slice(0, 2)), [['infra', 'i2']]);
	leaveFor({ kind: 'worker', asked: { host: 'herdr', id: 'p1' }, agent: 'infra', text: 'Task x closed', line: 'Task x closed', turn: 'Read it.' }, {}, ended.host, ended.base);
	assert.deepEqual(ended.told.at(-1), ['infra', undefined, 'Task x closed']);
});

test('a host that takes neither the prompt nor the notice fails no close and loses no result, and the close says so', async () => {
	const fails = (status: number, stderr: string) => Object.assign(new Error(`Command failed: booster …\n${stderr}`), { status, stderr });
	const cases: [Error, (command: string) => string][] = [
		[fails(2, 'booster: unknown command "x"\n\nUsage: booster [command] [arguments]\n'), (command) => `booster does not know the command '${command}'`],
		[fails(1, '2026/12/13 11:49:39 no booster core is running (no listener on /run/booster.sock)\n'), (command) => `booster ${command}: no booster core is running (no listener on /run/booster.sock)`],
		[fails(1, '2026/12/13 11:49:39 invalid result: it has no text\n'), (command) => `booster ${command}: invalid result: it has no text`],
		[Object.assign(new Error('spawnSync booster ENOENT'), { code: 'ENOENT' }), (command) => `booster ${command}: spawnSync booster ENOENT`],
	];
	for (const [error, why] of cases) {
		const setup = ownMachine();
		const { closeIn, worker: own, id } = await ownClose(setup, setup.main, 'holds — merged');
		const { prompt, resultWaits } = boosterAgentHost(() => { throw error; });
		Object.assign(setup.host, { prompt, resultWaits });
		assert.equal(
			(await closeIn(own))?.context,
			`the result of Task feat-own waits for session i1: its next prompt brings it (${why('prompt')}); the Operator gets no notice of it (${why('result')})\nThis worker session closes once your turn has ended: do the Cleanup of the Task in this turn, and start no new work.`,
		);
		assert.deepEqual(setup.calls, [['finish', id, 'feat-own', 'merged']], 'the worker is done all the same');
		assert.match((await promptIn(setup.infra, setup.main, setup.host)).context, /^- Task feat-own closed/m);
	}
});

test('booster is told with its command result, the session only when there is one', () => {
	const runs: string[][] = [];
	const host = boosterAgentHost((args) => { runs.push(args); return ''; });
	host.resultWaits('infra', 'i1', 'Task x closed');
	host.resultWaits('infra', undefined, 'Task y closed');
	assert.deepEqual(runs, [['result', '-agent', 'infra', '-session', 'i1', 'Task x closed'], ['result', '-agent', 'infra', 'Task y closed']]);
});

test('a request session is closed with no word of a finished Task, so it keeps no row', () => {
	const { host, runs } = refusesFinished(1, 'no request session has one');
	host.closeWhenIdle('r1');
	assert.deepEqual(runs, [['close', '-idle', 'r1']]);
});

/** booster as a command line that fails each close with `-finished`; `runs` has every command it got. */
function refusesFinished(status: number, stderr: string) {
	const runs: string[][] = [];
	const host = boosterAgentHost((args) => {
		runs.push(args);
		if (args.includes('-finished')) throw Object.assign(new Error(`Command failed: booster …\n${stderr}`), { status, stderr });
		return '';
	});
	return { host, runs };
}

test('a booster older than -finished ends the session with the close it knows', async () => {
	const setup = ownMachine();
	const { closeIn, worker: own, id } = await ownClose(setup, setup.main, 'holds — merged');
	const { host, runs } = refusesFinished(2, 'flag provided but not defined: -finished\nUsage of close:\n  -idle\n');
	setup.host.closeFinished = host.closeFinished;
	assert.match((await closeIn(own))?.context ?? '', /^This worker session closes once your turn has ended/m);
	assert.deepEqual(runs, [['close', '-idle', '-finished', 'feat-own', id, 'merged'], ['close', '-idle', id]]);
});

test('a close that booster refuses leaves the session open, and the line says why', async () => {
	const setup = ownMachine();
	const { closeIn, worker: own } = await ownClose(setup, setup.main, 'holds — merged');
	const { host, runs } = refusesFinished(1, '2026/12/14 11:49:39 no booster core is running\n');
	setup.host.closeFinished = host.closeFinished;
	assert.match((await closeIn(own))?.context ?? '', /^this worker session stays open: booster close: no booster core is running$/m);
	assert.equal(runs.length, 1, 'the old close is only for a booster that does not know the new one');
});

test("a finished session's line is the proof on one line, or the Task's goal where the close gave none", async () => {
	const cases: [string, string][] = [
		['holds — PR #12 merged as abc123,\n  seen in the\tinstalled build', 'PR #12 merged as abc123, seen in the installed build'],
		['Holds: --finished is sent', '--finished is sent'],
		['holds - доказ', 'доказ'],
		['holds', 'Make my change'],
		['holds — ', 'Make my change'],
		['holds — -', 'Make my change'],
		[`holds — ${'a'.repeat(400)}`, `${'a'.repeat(299)}…`],
	];
	for (const [doneWhen, line] of cases) {
		const setup = ownMachine();
		const { closeIn, worker: own, id } = await ownClose(setup, setup.main, doneWhen);
		await closeIn(own);
		assert.deepEqual(setup.calls.at(-1), ['finish', id, 'feat-own', line], doneWhen);
	}
});

test('two workers that close at the same moment leave two results, and the first prompt brings both', async () => {
	const setup = ownMachine();
	const closes: (() => unknown)[] = [];
	for (const [branch, task] of [['feat/one', 'feat-one'], ['feat/two', 'feat-two']] as const) {
		assert.equal((await worker(setup.infra, setup.main, ownArgs(branch), setup.host)).error, undefined);
		const record = readRecord(setup.repo.main, task, setup.base)!;
		putRecord(setup.repo.main, { ...record, header: { ...record.header, status: 'closed', closed: '2026-12-13' }, close: new Map([['Done when', 'holds — merged']]) }, setup.base);
		const env = { ...inSession(setup.base, setup.sessions.at(-1)!.id), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' };
		const cwd = join(setup.repo.dir, 'proj.worktrees', task);
		closes.push(() => taskCloseHandler(() => setup.host)({ harness: 'fake', name: 'task.close', task, record: record.path, cwd } as CoreEvent, handlerContext(cwd, env)));
	}
	await Promise.all(closes.map((close) => close()));
	// The first of the two queued prompts brings the other result too, so the second one starts no turn.
	const [one, two] = typedInto(setup.calls, 'i1').sort();
	const { context, stop } = await promptIn(setup.infra, setup.main, setup.host, { prompt: one });
	const [its, other] = one!.includes('feat-one') ? ['feat-one', 'feat-two'] : ['feat-two', 'feat-one'];
	assert.deepEqual(stop, []);
	assert.match(context, new RegExp(`^- Task ${other} closed`, 'm'));
	assert.doesNotMatch(context, new RegExp(`Task ${its} `), 'the prompt itself says it');
	assert.deepEqual(waitingResults(setup.base), []);
	assert.match((await promptIn(setup.infra, setup.main, setup.host, { prompt: two })).stop.join(), new RegExp(`^kalfa: Task ${other} closed: a prompt before this one brought the result already`));

	for (const close of closes) await close();
	const both = await promptIn(setup.infra, setup.main, setup.host);
	assert.match(both.context, /^- Task feat-one closed[\s\S]*^- Task feat-two closed/m, "the Operator's prompt brings both");

	// Also in the same millisecond, for the same session.
	leave(setup.base, 'i1', 'one', 5);
	leave(setup.base, 'i1', 'two', 5);
	assert.deepEqual(waitingResults(setup.base).map((r) => r.text).sort(), ['one', 'two']);
});

test('a /clear or a Reset loses no result: the session start tells the Operator of it and the next prompt brings it', async () => {
	const { base, infra } = machine();
	const { host } = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }]);
	const main = mainOf(base, 'i1');
	const now = Date.now();
	leave(base, 'i1', 'Task feat-own closed', now);
	leave(base, 'i1', 'Task feat-other closed', now + 1);
	const started = await startIn(infra, main, host, 'clear');
	assert.equal(started?.notice, 'kalfa: requests: 2 results of work that ended wait; the next prompt brings them');
	assert.doesNotMatch(started?.context ?? '', /feat-own/, 'a second /clear before the first prompt would lose what the start gave');
	const after = await promptIn(infra, main, host, { prompt: 'continue', session: 'c2' });
	assert.match(after.context, /^- Task feat-own closed\n- Task feat-other closed$/m);
	assert.equal((await startIn(infra, main, host, 'clear'))?.notice, undefined);
});

test('a result is taken away only when the session got it: a held prompt, a notification, a subagent and a lost output leave it', async () => {
	const { base, infra } = machine();
	const { host } = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }]);
	const main = mainOf(base, 'i1');
	leave(base, 'i1', 'Task feat-own closed');
	const held = await promptIn(infra, main, host, { core: { block: 'Not sent. This session was idle 2 h.' } });
	assert.deepEqual([held.context, held.block], ['', ['Not sent. This session was idle 2 h.']]);
	assert.equal((await promptIn(infra, main, host, { prompt: '<task-notification>\nA build ended.' })).context, '', 'nobody may be there to read the report');
	assert.equal((await promptIn(infra, main, host, { subagent: true })).context, '');
	assert.match((await promptIn(infra, main, host, { delivered: false })).context, /feat-own/);
	assert.match((await promptIn(infra, main, host)).context, /feat-own/, 'the hook ended before the harness had its output, so the result comes again');
	assert.equal((await promptIn(infra, main, host)).context, '');
});

test('when the session that started the work has ended, the result is for the Agent\'s main session, the one that lives or the next one', async () => {
	const setup = ownMachine();
	const noRole = inSession(setup.base, 'i2');
	const { closeIn, worker: own } = await ownClose(setup, noRole, 'holds — merged');
	// The session ends after the result was left for it.
	assert.match((await closeIn(own))?.context ?? '', /^the result of Task feat-own waits for session i2: booster types it there as a prompt of its own once that session is free$/m);
	assert.equal((await promptIn(setup.infra, setup.main, setup.host)).context, '', 'the main session leaves it while the other one lives');
	end(setup.sessions, 'i2');
	assert.equal((await promptIn(setup.infra, setup.main, undefined)).context, '', 'and while the host cannot say');
	const down: AgentHost = { ...setup.host, sessions: () => { throw new Error('the core is down'); } };
	assert.equal((await promptIn(setup.infra, setup.main, down)).context, '');
	assert.equal((await promptIn(setup.infra, { ...setup.main, KALFA_AGENT: 'tools' }, setup.host)).context, '', "another Agent's main session does not get it");
	assert.equal((await promptIn(setup.infra, inSession(setup.base, 'i3'), setup.host)).context, '', 'nor does a session with no role');
	assert.match((await promptIn(setup.infra, setup.main, setup.host)).context, /^- Task feat-own closed/m);

	// The session ended before the close, with a main session there, and with none.
	assert.match((await closeIn(own))?.context ?? '', /waits for session i1, the main session of Agent infra \(no agent lives in session i2\): booster types it there as a prompt of its own once that session is free/);
	const [typed] = typedInto(setup.calls, 'i1');
	assert.deepEqual(await promptIn(setup.infra, setup.main, down, { prompt: typed, delivered: false }), NOTHING, 'its own prompt brings it, also while the host cannot say who lives');
	assert.deepEqual(setup.told, [], 'each had a live session to go to');
	end(setup.sessions, 'i1');
	assert.match((await closeIn(own))?.context ?? '', /waits for the next main session of Agent infra, since none lives now \(no agent lives in session i2\): its first prompt brings it\n.*closes once your turn has ended/);
	setup.sessions.push({ id: 'i9', dir: setup.infra, agent: 'infra', role: 'main' });
	assert.equal((await promptIn(setup.infra, mainOf(setup.base, 'i9'), setup.host)).context.match(/^- Task feat-own closed/gm)?.length, 2);
	assert.equal(promptsOf(setup.calls).length, 2, 'one for each close with a live session');
	assert.equal(setup.told.length, 1, 'and a notice for the one with none');
});

test("a result for a shell goes to the Agent's main session; a host that cannot say who lives is no failure of the close", async () => {
	const shell = ownMachine();
	const first = await ownClose(shell, { ...shell.main, BOOSTER_SESSION_ID: 'sh', KALFA_AGENT_ROLE: undefined }, 'holds — merged');
	assert.match((await first.closeIn(first.worker))?.context ?? '', /waits for session i1, the main session of Agent infra \(no agent lives in session sh\)/);
	assert.match((await promptIn(shell.infra, shell.main, shell.host)).context, /^- Task feat-own closed/m);

	const down = ownMachine();
	const second = await ownClose(down, down.main, 'not met — the core is down');
	const sessions = down.host.sessions;
	down.host.sessions = () => { throw new Error('the core is down'); };
	assert.equal((await second.closeIn(second.worker))?.context, 'the result of Task feat-own waits for session i1, or the main session of Agent infra once that one has ended: its next prompt brings it (the core is down)');
	assert.equal(down.told.length, 1);
	down.host.resultWaits = down.host.sessions;
	assert.match((await second.closeIn(second.worker))?.context ?? '', /its next prompt brings it \(the core is down\); the Operator gets no notice of it$/, 'the reason stands there once');
	down.host.sessions = sessions;
	assert.match((await promptIn(down.infra, down.main, down.host)).context, /Done when: not met — the core is down/);
});

test('a starting session the Operator does not talk to gets the result as a prompt', async () => {
	const setup = ownMachine();
	// The host named an Agent for a session in a folder no Agent owns, with no role.
	const free = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	setup.sessions.push({ id: 'f1', dir: free, agent: 'infra' });
	const env = { ...inSession(setup.base, 'f1'), KALFA_AGENT: 'infra' };
	const started = await worker(free, env, ownArgs(), setup.host);
	assert.match(started.out, /^Its Task close tells this session the result, as a later prompt: do not wait in this turn\.$/m);
	const record = readRecord(setup.repo.main, 'feat-own', setup.base)!;
	const closed = { ...record, header: { ...record.header, status: 'closed' as const, closed: '2026-12-13' }, close: new Map([['Done when', 'holds — merged']]) };
	putRecord(setup.worktree, closed, setup.base);
	setup.calls.length = 0;
	const own = { ...inSession(setup.base, setup.sessions.at(-1)!.id), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' };
	const result = await taskCloseHandler(() => setup.host)({ harness: 'fake', name: 'task.close', task: 'feat-own', record: record.path, cwd: setup.worktree } as CoreEvent, handlerContext(setup.worktree, own));
	assert.match(result?.context ?? '', /^told session f1, which started this work, of the result$/m);
	assert.deepEqual(setup.calls[0], ['prompt', 'f1', resultPrompt(closed, setup.worktree)]);
	const longGoal = { ...closed, header: { ...closed.header, goal: 'a page long '.repeat(400) } };
	assert.ok(resultPrompt(longGoal, '/r').length < 600, 'the prompt names the goal, the record holds it');
	assert.ok(promptsOf(setup.calls).every(isAgentPrompt));
	assert.deepEqual(waitingResults(setup.base), []);
	assert.deepEqual(setup.told, [], 'what is typed needs no notice');
});

test('the Operator talks to a main session and to one with no role where an Agent owns the folder, and to no other', () => {
	const { base, infra } = machine();
	const free = gitRepo({});
	const cases: [Parameters<typeof isOperatorHostSession>[0], boolean][] = [
		[{ id: 'a', dir: infra, agent: 'infra', role: 'main' }, true],
		[{ id: 'b', dir: infra }, true],
		[{ id: 'c', dir: free, agent: 'infra', role: 'main' }, true],
		[{ id: 'd', dir: free, agent: 'infra' }, false],
		[{ id: 'e', dir: free }, false],
		[{ id: 'f', dir: infra, agent: 'infra', role: 'request' }, false],
		[{ id: 'g', dir: infra, agent: 'infra', role: 'worker' }, false],
		[{ id: 'h', dir: infra, shell: true }, false],
	];
	for (const [session, expected] of cases) assert.equal(isOperatorHostSession(session, base), expected, JSON.stringify(session));
});

test("several results share the room the others leave of the harness's cap; what does not fit comes with the next prompt", async () => {
	const { base, infra } = machine();
	const { host } = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }]);
	const main = mainOf(base, 'i1');
	for (let n = 1; n <= 20; n++) leave(base, 'i1', `Task feat-${n} closed ${'x'.repeat(700)}`, Date.now() + n);
	const core = { context: 'h'.repeat(6000) };
	const seen: string[] = [];
	let prompts = 0;
	while (waitingResults(base).length) {
		const left = waitingResults(base).length;
		const { context, notice } = await promptIn(infra, main, host, { cap: 10_000, ...(prompts++ === 0 && { core }) });
		assert.ok(context.length <= 10_000, `${context.length} characters`);
		const given = [...context.matchAll(/^- Task (feat-\d+) /gm)].map((m) => m[1]!);
		assert.ok(given.length > 0 && given.length === left - waitingResults(base).length, 'only what was given is taken away');
		if (given.length < left) {
			assert.match(context, /^\d+ results? more waits?; the next prompt brings (it|them)\.$/m);
			assert.match(notice, /given with this prompt; \d+ results? more/);
		}
		seen.push(...given);
	}
	assert.deepEqual(seen, Array.from({ length: 20 }, (_, i) => `feat-${i + 1}`), 'each once, the oldest first');
	assert.equal(prompts, 3);

	leave(base, 'i1', 'Task feat-late closed');
	const full = await promptIn(infra, main, host, { cap: 10_000, core: { context: 'h'.repeat(9_900) } });
	assert.doesNotMatch(full.context, /feat-late/);
	assert.equal(full.notice, 'kalfa: requests: 1 result waits; the next prompt brings it. This one has no room for it.');
	assert.match((await promptIn(infra, main, host, { cap: 10_000 })).context, /feat-late/);
	assert.equal(giveResults([], 0).context, undefined);
});

test("a long goal is cut in a result, so one worker's page of a goal does not fill the cap", async () => {
	const setup = ownMachine();
	const args = ownArgs().map((arg) => (arg === 'Make' ? `Make ${'a very long goal '.repeat(300)}` : arg));
	assert.equal((await worker(setup.infra, setup.main, args, setup.host)).error, undefined);
	const record = readRecord(setup.repo.main, 'feat-own', setup.base)!;
	putRecord(setup.worktree, { ...record, header: { ...record.header, status: 'closed', closed: '2026-12-13' }, close: new Map([['Done when', `holds — ${'proof '.repeat(300)}`]]) }, setup.base);
	const own = { ...inSession(setup.base, 'new3'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' };
	let typed = '';
	setup.host.prompt = (_, text) => {
		typed = text;
		throw new Error('refused');
	};
	await taskCloseHandler(() => setup.host)({ harness: 'fake', name: 'task.close', task: 'feat-own', record: record.path, cwd: setup.worktree } as CoreEvent, handlerContext(setup.worktree, own));
	const [result] = waitingResults(setup.base);
	assert.ok(result!.text.length < 1000, `${result!.text.length} characters`);
	assert.match(result!.text, /…\n {2}Done when: holds — proof .*…\n {2}Its record: /);
	const line = setup.told[0]![2]!;
	assert.match(line, /^Task feat-own closed, Done when holds: Make a very long goal .*…$/);
	assert.ok(line.length < 300, `${line.length} characters: booster cuts at 300`);
	assert.ok(typed.includes(line) && typed.length < 900 && !typed.includes('\n'), `${typed.length} characters typed`);
});

const GOES_ON = 'Start the next step only where the Operator already approved it; otherwise ask. Then end the turn: the Operator did not start it, and waits while it runs.';
const TYPES_IT = 'booster types it there as a prompt of its own once that session is free';

interface Ending {
	/** What the prompt says after the result's id. */
	says: string;
	/** What ended, as the stop of a late prompt names it. */
	what: string;
	/** The notice of one that waits. */
	line: string;
	/** What an Operator's prompt brings. */
	background: string[];
	/** Starts the work from the session with `starter` and returns what ends it, by default in the session that ends such work; that returns what it says of the result. */
	begin(setup: ReturnType<typeof ownMachine>, starter: NodeJS.ProcessEnv): Promise<(by?: NodeJS.ProcessEnv) => Promise<string>>;
}

/** The two results besides a worker's, each of work that a session of Agent infra started. */
const ENDINGS: Record<string, (setup: ReturnType<typeof ownMachine>) => Ending> = {
	'the end of a request': () => ({
		says: `Request a-field to Agent tools is done, its answer checked: A field. Its answer was checked already: read it (kalfa agents request show a-field) and tell the Operator the outcome in a few lines. ${GOES_ON}`,
		what: 'Request a-field to Agent tools is done',
		line: 'Request a-field to Agent tools is done, its answer checked: A field',
		background: ['- Request a-field of this Agent to Agent tools is done, its answer checked: A field', '  The thread: kalfa agents request show a-field'],
		async begin({ base, infra, tools, host }, starter) {
			const receiver = { ...inSession(base, 't1'), KALFA_AGENT: 'tools', KALFA_AGENT_ROLE: 'request' };
			for (const [cwd, env, args] of [[infra, starter, ['new', '--to', 'tools', '--summary', 'A field']], [tools, receiver, ['take', 'a-field']], [tools, receiver, ['answer', 'a-field']]] as const)
				assert.equal((await request(cwd, env, [...args], args[0] === 'take' ? '' : 'Merged as abc123.', host)).error, undefined);
			return async (by = { ...inSession(base, 'q1'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'request' }) => (await request(infra, by, ['done', 'a-field'], '', host)).out;
		},
	}),
	"an orchestrator's result": ({ repo }) => ({
		says: `Task both-tools closed, Done when holds: Change both tools. Read its record (kalfa planner task show --handoff --task both-tools, in ${repo.main}), check its proof once with a read-only command and tell the Operator in a few lines. ${GOES_ON}`,
		what: 'Task both-tools closed',
		line: 'Task both-tools closed, Done when holds: Change both tools',
		background: ['- Task both-tools closed by its orchestrator: Change both tools', '  Done when: holds — tested together', `  Its record: kalfa planner task show --handoff --task both-tools, in ${repo.main}`],
		async begin({ base, infra, host, sessions }, starter) {
			assert.equal((await orchestrator(infra, starter, ['--name', 'both-tools', 'Change', 'both tools', '--done-when', 'they work together'], host)).error, undefined);
			const own = { ...inSession(base, sessions.at(-1)!.id), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'orchestrator' };
			const record = readRecord(repo.main, 'both-tools', base)!;
			putRecord(repo.main, { ...record, header: { ...record.header, status: 'closed', closed: '2026-12-13' }, close: new Map([['Done when', 'holds — tested together']]) }, base);
			const event = { harness: 'fake', name: 'task.close', task: 'both-tools', record: record.path, cwd: repo.main } as CoreEvent;
			return async (by = own) => (await taskCloseHandler(() => host)(event, handlerContext(repo.main, by)))?.context ?? '';
		},
	}),
};

for (const [name, endingOf] of Object.entries(ENDINGS)) {
	const kind = name.includes('request') ? 'request' : 'orchestrator';
	/** The work of `starter` (the main session i1 by default), up to its end. */
	const begun = async (starterOf = (setup: ReturnType<typeof ownMachine>): NodeJS.ProcessEnv => setup.main) => {
		const setup = ownMachine();
		const ending = endingOf(setup);
		const finish = await ending.begin(setup, starterOf(setup));
		setup.calls.length = 0;
		return { ...setup, ending, finish };
	};

	test(`${name} is typed into the live session that started the work, after it is kept, and that prompt brings it once`, async () => {
		for (const [id, starterOf] of [['i1', undefined], ['i2', ({ base }: { base: NodeJS.ProcessEnv }) => inSession(base, 'i2')]] as const) {
			const { base, infra, main, host, calls, told, ending, finish } = await begun(starterOf);
			const { prompt } = host;
			host.prompt = (...args) => {
				assert.equal(waitingResults(base).length, 1, 'a free session takes the prompt at once, so the result is kept first');
				prompt(...args);
			};
			assert.ok((await finish()).includes(` waits for session ${id}: ${TYPES_IT}`));
			const typed = typedInto(calls, id);
			assert.deepEqual(typed, [`kalfa ${kind} result ${waitingResults(base)[0]!.id}: ${ending.says}`]);
			assert.ok(isAgentPrompt(typed[0]!), 'the idle guard lets it pass');
			assert.deepEqual(told, [], 'what the host types needs no notice');

			const env = id === 'i1' ? main : inSession(base, id);
			assert.deepEqual(await promptIn(infra, env, host, { prompt: typed[0] }), NOTHING, 'the prompt says it all');
			assert.deepEqual(waitingResults(base), []);
			assert.deepEqual(await promptIn(infra, env, host), NOTHING, "the Operator's next prompt does not bring it again");
		}
	});

	test(`${name}: an Operator's prompt that comes first brings it as background, and the late prompt starts no turn`, async () => {
		const { infra, main, host, calls, ending, finish } = await begun();
		await finish();
		assert.equal((await promptIn(infra, main, host)).context, [RESULTS_LEAD, ...ending.background].join('\n'));
		const [typed] = typedInto(calls, 'i1');
		const late = { ...NOTHING, stop: [`kalfa: ${ending.what}: a prompt before this one brought the result already, so this one starts no second turn.`] };
		assert.deepEqual(await promptIn(infra, main, host, { prompt: typed }), late);
		assert.deepEqual(await promptIn(infra, main, host), NOTHING);
	});

	test(`${name} with no live session waits for the Agent's next main session, and the host is told`, async () => {
		const { base, infra, host, calls, sessions, told, ending, finish } = await begun();
		end(sessions, 'i1');
		assert.match(await finish(), / waits for the next main session of Agent infra, since none lives now \(no agent lives in session i1\): its first prompt brings it$/m);
		assert.deepEqual(promptsOf(calls), [], 'no session is started for it, and i2 with no role is not the main session');
		assert.deepEqual(told, [['infra', 'i1', ending.line]]);
		sessions.push({ id: 'i9', dir: infra, agent: 'infra', role: 'main' });
		assert.equal((await promptIn(infra, mainOf(base, 'i9'), host)).context, [RESULTS_LEAD, ...ending.background].join('\n'));
		assert.deepEqual(waitingResults(base), []);
	});

	test(`${name} whose prompt booster refuses waits for the next prompt, and the host is told`, async () => {
		const { infra, main, host, told, ending, finish } = await begun();
		host.prompt = boosterAgentHost(() => { throw Object.assign(new Error('Command failed'), { status: 1, stderr: '2026/12/13 11:49:39 32 prompts wait in the session already\n' }); }).prompt;
		assert.ok((await finish()).includes(' waits for session i1: its next prompt brings it (booster prompt: 32 prompts wait in the session already)'));
		assert.deepEqual(told, [['infra', 'i1', ending.line]]);
		assert.equal((await promptIn(infra, main, host)).context, [RESULTS_LEAD, ...ending.background].join('\n'));
	});

	test(`${name} is nothing to tell the session that ended the work itself, also when it stands in for the one that started it`, async () => {
		const own = await begun();
		assert.doesNotMatch(await own.finish(own.main), /waits for/);
		const standsIn = await begun(({ base }) => inSession(base, 'i2'));
		end(standsIn.sessions, 'i2');
		assert.doesNotMatch(await standsIn.finish(standsIn.main), /waits for/);
		for (const { base, calls, told } of [own, standsIn]) assert.deepEqual([promptsOf(calls), told, waitingResults(base)], [[], [], []]);
	});
}

test('a request of a main session goes on without it: a request session answers and checks, and only the end comes to the main session', async () => {
	for (const role of ['main', undefined] as const) {
		const { base, app, infra } = machine();
		const { host, calls, sessions, told } = fakeHost([{ id: 'w1', dir: app, agent: role && 'work', role }], { 'github.com/o/infra': infra, 'github.com/o/app': app });
		const asker: NodeJS.ProcessEnv = role ? { ...inSession(base, 'w1'), KALFA_AGENT: 'work', KALFA_AGENT_ROLE: role } : inSession(base, 'w1');
		const asked = await request(app, asker, ['new', '--to', 'infra', '--summary', 'A database'], 'Please.', host);
		assert.match(asked.out, /^Do not wait in this turn: a request session of Agent work answers its questions and checks the answer, and the end of the thread comes here as a later prompt\.$/m);
		const receiver = { ...inSession(base, 'new1'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'request' };
		await request(infra, receiver, ['take', 'a-database'], '', host);
		calls.length = 0;

		const question = await request(infra, receiver, ['ask', 'a-database'], 'Which region?', host);
		assert.match(question.out, /started request session new2 of Agent work for the thread, with the nudge/);
		assert.deepEqual(calls.shift()?.slice(0, 4), ['start', app, 'work', 'request']);
		const ownSide = { ...inSession(base, 'new2'), KALFA_AGENT: 'work', KALFA_AGENT_ROLE: 'request' };
		await request(app, ownSide, ['reply', 'a-database'], 'Falkenstein.', host);
		assert.equal(calls.shift()?.[1], 'new1', 'a request session gets its prompts as before');
		await request(infra, receiver, ['answer', 'a-database'], 'Done: abc123.', host);
		assert.deepEqual(calls.shift()?.slice(0, 2), ['prompt', 'new2'], 'the answer goes to the request session of the asking side');
		assert.deepEqual(waitingResults(base), [], 'a question and an answer are not for the main session');
		assert.deepEqual(told, []);

		const done = await request(app, ownSide, ['done', 'a-database'], '', host);
		assert.match(done.out, /^the end of 'a-database' waits for session w1: booster types it there as a prompt of its own once that session is free$/m);
		assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', 'w1'], ['close', 'new2'], ['close', 'new1']]);
		assert.equal(
			(await promptIn(app, asker, host)).context,
			[RESULTS_LEAD, '- Request a-database of this Agent to Agent infra is done, its answer checked: A database', '  The thread: kalfa agents request show a-database'].join('\n'),
		);
		assert.equal((await promptIn(app, asker, host)).context, '');
		assert.ok(sessions.some((s) => s.id === 'w1'));
	}
});

test("a drop comes to the Agent's main session when the asking one has ended, with its reason; the session that ends a thread is told nothing", async () => {
	const { base, app, infra } = machine();
	const { host, calls, sessions, told } = fakeHost([{ id: 'w1', dir: app }], { 'github.com/o/infra': infra, 'github.com/o/app': app });
	const asker = inSession(base, 'w1');
	for (const summary of ['First', 'Second', 'Third']) await request(app, asker, ['new', '--to', 'infra', '--summary', summary], 'Please.', host);
	const own = await request(app, asker, ['drop', 'first', 'not needed'], '', host);
	assert.doesNotMatch(own.out, /waits for/, 'it dropped the thread itself');
	end(sessions, 'w1');
	sessions.push({ id: 'w2', dir: app, agent: 'work', role: 'main' });
	const main: NodeJS.ProcessEnv = { ...inSession(base, 'w2'), KALFA_AGENT: 'work', KALFA_AGENT_ROLE: 'main' };
	assert.doesNotMatch((await request(app, main, ['drop', 'second', 'not needed'], '', host)).out, /the end of/, 'the main session that stands in for the asking one dropped it');

	assert.deepEqual(told, []);

	calls.length = 0;
	const dropped = await request(infra, inSession(base, 'new3'), ['drop', 'third', 'not ours'], '', host);
	assert.match(dropped.out, /^the end of 'third' waits for session w2, the main session of Agent work \(no agent lives in session w1\): booster types it there as a prompt of its own once that session is free$/m);
	const [typed] = typedInto(calls, 'w2');
	assert.equal(typed, `kalfa request result ${waitingResults(base)[0]!.id}: Request third to Agent infra was dropped by Agent infra: Third. Read why (kalfa agents request show third) and tell the Operator the reason in a few lines. ${GOES_ON}`);
	assert.ok(!calls.some((c) => c[0] === 'start'), 'no session is started to read of a drop');
	assert.deepEqual(told, []);
	assert.match((await promptIn(app, main, host)).context, /^- Request third of this Agent to Agent infra was dropped by Agent infra: Third$/m);
	assert.deepEqual(waitingResults(base), []);
	assert.deepEqual((await promptIn(app, main, host, { prompt: typed })).stop, ['kalfa: Request third to Agent infra was dropped by Agent infra: a prompt before this one brought the result already, so this one starts no second turn.']);
});

test('a thread the main session took for the Operator goes on in a request session, also after a worker, and a drop tells the main session to stop its work', async () => {
	const { base, app, infra } = machine();
	const repo = ownMachine().repo;
	const { host, calls, sessions, told } = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }], { 'github.com/o/infra': repo.main });
	const asker = { ...inSession(base, 'w1'), KALFA_AGENT: 'work', KALFA_AGENT_ROLE: 'worker' };
	sessions.push({ id: 'w1', dir: app, agent: 'work', role: 'worker' });
	await request(app, asker, ['new', '--to', 'infra', '--summary', 'By hand'], 'Please.', host);
	end(sessions, readThread([memoryHome(base)], 'by-hand').sessions!.receiver!.id);
	const main = mainOf(base, 'i1');
	await request(infra, main, ['take', 'by-hand'], '', host);
	const given = await request(infra, main, ['worker', 'by-hand', '--branch', 'feat/own', 'Make it', '--done-when', 'it is merged'], '', host);
	assert.match(given.out, /^Its Task close writes the result in the thread, and a request session checks it and answers: do not wait in this turn\.$/m);
	const record = readRecord(repo.main, 'feat-own', base)!;
	putRecord(repo.main, { ...record, header: { ...record.header, status: 'closed', closed: '2026-12-13' }, close: new Map([['Done when', 'holds — merged']]) }, base);
	const cwd = join(repo.dir, 'proj.worktrees', 'feat-own');
	const own = { ...inSession(base, sessions.at(-1)!.id), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' };
	calls.length = 0;
	const closed = await taskCloseHandler(() => host)({ harness: 'fake', name: 'task.close', task: 'feat-own', record: record.path, cwd } as CoreEvent, handlerContext(cwd, own));
	assert.match(closed?.context ?? '', /started request session new\d+ of Agent infra for the thread, with the nudge/);
	assert.ok(!calls.some((c) => c[1] === 'i1'), 'the close starts no turn in the main session');
	assert.deepEqual(told, [], 'the request session was told, so the Operator has nothing to read yet');

	const dropped = await request(app, asker, ['drop', 'by-hand', 'not needed'], '', host);
	assert.match(dropped.out, /^the end of 'by-hand' waits for session i1: booster types it there as a prompt of its own once that session is free$/m);
	assert.deepEqual(typedInto(calls, 'i1').map((text) => text.replace(/result \w+/, 'result <id>')), [
		`kalfa request result <id>: Request by-hand from Agent work was dropped by Agent work, so its work stops: By hand. Stop its work, read why (kalfa agents request show by-hand) and tell the Operator the reason in a few lines. ${GOES_ON}`,
	]);
	assert.deepEqual(told, []);
	assert.match((await promptIn(infra, main, host)).context, /^- Request by-hand from Agent work, which this session took, was dropped by Agent work, so its work stops: By hand$/m);
});

test('a broken result counts as none, half a file is never seen, and one nobody read for a month is removed', () => {
	const { base } = machine();
	const day = 86_400_000;
	const aged = (text: string, days: number) => {
		leave(base, 'i1', text);
		const at = new Date(Date.now() - days * day);
		utimesSync(waitingResults(base).find((r) => r.text === text)!.path, at, at);
	};
	aged('forgotten', 31);
	aged('kept', 29);
	assert.deepEqual(waitingResults(base).map((r) => r.text), ['kept']);
	const dir = resultsDir(base);
	writeFileSync(join(dir, 'infra.booster-i1.1-x.json'), 'not json');
	writeFileSync(join(dir, '.half'), '{"agent":');
	assert.deepEqual(waitingResults(base).map((r) => r.text), ['kept']);
});
