import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { registryPath } from '../../src/core/agents.ts';
import { type AgentHost, type HostAgentSession, isAgentPrompt } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { readLine } from '../../src/core/line-of-work.ts';
import { memoryHome } from '../../src/core/memory/home.ts';
import type { HandlerContext } from '../../src/core/modules.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { readRecord, writeRecord } from '../../src/core/task-record.ts';
import { captureIo, gitRepo, tempRepo } from '../../test/helpers.ts';
import { cloned } from '../../test/space-fixtures.ts';
import { requestCommand, workerCommand } from './command.ts';
import { DELEGATE_LINE, mainSessionLine, requestSessionLine, requestsModule, sessionStartHandler, taskCloseHandler } from './handlers.ts';
import { RENUDGE_MS, renudgeDue } from './nudge.ts';
import { readThread, threadPath } from './threads.ts';
import { resultPrompt, workerPrompt } from './worker.ts';

const REGISTRY = ['schema: 1', 'agents:', '  infra:', '    store: github.com/o/infra', '  work:', '    store: github.com/o/work', '    repositories: [github.com/o/app]', '  tools:', '    store: github.com/o/tools', ''].join('\n');

function repoWithOrigin(name: string): string {
	const repo = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', `git@github.com:o/${name}.git`]);
	return repo;
}

/** A machine with the requests Module on and the registry; repositories of three Agents. */
function machine(modules = '[requests]') {
	const home = tempRepo({ '.config/kalfa/config.yaml': `schema: 1\nmodules: ${modules}\n` });
	const base: NodeJS.ProcessEnv = { HOME: home };
	mkdirSync(memoryHome(base), { recursive: true });
	writeFileSync(registryPath(memoryHome(base)), REGISTRY);
	return { base, app: repoWithOrigin('app'), infra: repoWithOrigin('infra'), tools: repoWithOrigin('tools') };
}

/** booster as the tests see it: the live sessions, the Project list, and every start and prompt. */
function fakeHost(sessions: HostAgentSession[] = [], folders: Record<string, string> = {}) {
	const calls: string[][] = [];
	let count = sessions.length;
	const host: AgentHost = {
		name: 'booster',
		sessions: () => sessions,
		folderOf: (key) => folders[key],
		start(dir, agent, role, prompt) {
			calls.push(['start', dir, agent, role, prompt]);
			const id = `new${count++}`;
			sessions.push({ id, dir, agent, role });
			return id;
		},
		prompt: (id, text) => void calls.push(['prompt', id, text]),
		closeWhenIdle: (id) => void calls.push(['close', id]),
	};
	return { host, calls, sessions };
}

/** Every prompt the host was given, at a start or typed into a live session; each must pass the idle guard as another session's. */
const promptsOf = (calls: readonly string[][]) => calls.flatMap((c) => (c[0] === 'start' ? [c[4]!] : c[0] === 'prompt' ? [c[2]!] : []));

/** Ends the session `id` in the fake host's list. */
const end = (sessions: HostAgentSession[], id: string) => sessions.splice(sessions.findIndex((s) => s.id === id), 1);

/** The environment of a booster session with the id `id`. */
const inSession = (base: NodeJS.ProcessEnv, id: string): NodeJS.ProcessEnv => ({ ...base, BOOSTER_SESSION_ID: id, BOOSTER_SOCKET: '/run/booster.sock' });

async function request(cwd: string, env: NodeJS.ProcessEnv, args: string[], stdin = '', host?: AgentHost) {
	const io = captureIo(cwd, env, stdin);
	try {
		const code = await requestCommand(() => host).run(args, io);
		return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: undefined as string | undefined };
	} catch (error) {
		if (error instanceof KalfaError) return { code: 1, out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: error.message };
		throw error;
	}
}

const homeLog = (env: NodeJS.ProcessEnv) => execFileSync('git', ['-C', memoryHome(env), 'log', '--format=%s'], { encoding: 'utf8' }).trim().split('\n').reverse();

test('a request goes through its states in a request session of its own, each write a commit, each nudge to the other side', async () => {
	const { base, app, infra } = machine();
	const work = inSession(base, 'w1');
	const { host, calls } = fakeHost(
		[
			{ id: 'w1', dir: app, agent: 'work' },
			{ id: 'i1', dir: infra, agent: 'infra', role: 'main' },
		],
		{ 'github.com/o/infra': infra },
	);

	const asked = await request(app, work, ['new', '--to', 'infra', '--summary', 'A database for the app'], 'What: a Postgres database.\nWhy: the app stores alarms.', host);
	assert.equal(asked.error, undefined);
	assert.match(asked.out, /^Thread a-database-for-the-app: Agent work asks Agent infra \(hop 1\)\.$/m);
	assert.match(asked.out, /started request session new2 of Agent infra for the thread, with the nudge/);
	const id = 'a-database-for-the-app';
	assert.deepEqual(calls.shift(), ['start', infra, 'infra', 'request', `kalfa request ${id}: Agent work asks Agent infra: "A database for the app". Read it (kalfa request show ${id}), then take it at once: kalfa request take ${id}.`]);
	const opened = readThread(memoryHome(base), id);
	assert.equal(opened.status, 'open');
	assert.deepEqual(opened.from, { agent: 'work', session: { host: 'booster', id: 'w1' } });
	assert.deepEqual(opened.sessions, { receiver: { host: 'booster', id: 'new2' } }, 'the request session is written in the thread');
	assert.ok(opened.nudged, 'a nudge that reached the receiver is written');

	const infraMain = inSession(base, 'new2');
	const taken = await request(infra, infraMain, ['take', id], '', host);
	assert.match(taken.out, /^'a-database-for-the-app' is taken now\.$/m);
	assert.match(taken.out, /What: a Postgres database\./, 'the take shows the thread');
	assert.equal(calls.length, 0, 'a take nudges no one');

	await request(infra, infraMain, ['ask', id], 'Which region?', host);
	assert.deepEqual(calls.shift(), ['prompt', 'w1', `kalfa request ${id}: Agent infra asks a question about "A database for the app". Read it (kalfa request show ${id}), then answer it: kalfa request reply ${id}.`]);
	await request(app, work, ['reply', id], 'Falkenstein.', host);
	assert.equal(calls.shift()?.[1], 'new2', 'the reply goes to the session that took it');
	await request(infra, infraMain, ['answer', id], 'Done: commit abc123 on main; the database answers.', host);
	assert.equal(calls.shift()?.[1], 'w1', 'the answer goes to the asking session');
	const done = await request(app, work, ['done', id], '', host);
	assert.match(done.out, /is done now/);
	assert.match(done.out, /^request session new2 closes once its turn has ended$/m);
	assert.deepEqual(calls, [['close', 'new2']], 'done nudges no one and closes the request session; the asking session goes on');
	calls.length = 0;

	const thread = readThread(memoryHome(base), id);
	assert.deepEqual(
		thread.messages.map((m) => `${m.verb} ${m.by}`),
		['request work', 'take infra', 'ask infra', 'reply work', 'answer infra', 'done work'],
	);
	assert.deepEqual(thread.taker, { host: 'booster', id: 'new2' });
	assert.deepEqual(homeLog(base).filter((m) => m.startsWith('request')), [
		`request new ${id}: work → infra, hop 1`,
		`request nudged ${id} (infra)`,
		`request take ${id} (infra)`,
		`request ask ${id} (infra)`,
		`request reply ${id} (work)`,
		`request answer ${id} (infra)`,
		`request done ${id} (work)`,
	]);
});

test('each side may do only its own verbs, in the right status, with its text', async () => {
	const { base, app, infra, tools } = machine();
	const host = fakeHost().host;
	await request(app, base, ['new', '--to', 'infra', '--summary', 'One thing'], 'Please.', host);
	const cases: [string, NodeJS.ProcessEnv, string[], string, RegExp][] = [
		[app, base, ['take', 'one-thing'], '', /only the receiving Agent may take/],
		[infra, base, ['answer', 'one-thing'], 'Done.', /is open; answer needs it taken/],
		[infra, base, ['take', 'one-thing', 'extra'], '', /take takes the id only; a text goes on stdin/],
		[tools, base, ['take', 'one-thing'], '', /this session is Agent tools's; 'one-thing' is between work and infra/],
		[app, base, ['done', 'one-thing'], '', /is open; done needs it answered/],
	];
	for (const [cwd, env, args, stdin, says] of cases) assert.match((await request(cwd, env, args, stdin, host)).error ?? '', says, args.join(' '));
	await request(infra, base, ['take', 'one-thing'], '', host);
	assert.match((await request(infra, base, ['ask', 'one-thing'], '', host)).error ?? '', /give the question on stdin/);
	assert.match((await request(app, base, ['new', '--to', 'work', '--summary', 'Me'], 'x', host)).error ?? '', /cannot ask itself/);
	assert.match((await request(app, base, ['new', '--to', 'nobody', '--summary', 'X'], 'x', host)).error ?? '', /no Agent nobody in the registry/);
	assert.match((await request(app, base, ['new', '--to', 'infra', '--summary', 'X'], '', host)).error ?? '', /give the request on stdin/);
	const free = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	assert.match((await request(free, base, ['new', '--to', 'infra', '--summary', 'X'], 'x', host)).error ?? '', /this session has no Agent/);
	const dropped = await request(app, base, ['drop', 'one-thing', 'not', 'needed', 'now'], '', host);
	assert.match(dropped.out, /is dropped now/);
	assert.equal(readThread(memoryHome(base), 'one-thing').messages.at(-1)?.text, 'not needed now');
});

test('a nudge finds the session on the thread, else starts a request session in the store, and never goes to a main session', async () => {
	const { base, app, infra } = machine();
	const work = inSession(base, 'w1');
	const { host, calls, sessions } = fakeHost(
		[
			{ id: 'im', dir: infra, agent: 'infra', role: 'main' },
			{ id: 'wm', dir: '/stores/work', agent: 'work', role: 'main' },
		],
		{ 'github.com/o/infra': infra, 'github.com/o/work': '/stores/work' },
	);
	const thread = () => readThread(memoryHome(base), 'start-me');

	const asked = await request(app, work, ['new', '--to', 'infra', '--summary', 'Start me'], 'Please.', host);
	assert.match(asked.out, /started request session new2 of Agent infra for the thread, with the nudge/);
	assert.deepEqual(calls.shift()?.slice(0, 4), ['start', infra, 'infra', 'request']);

	const receiver = inSession(base, 'new2');
	await request(infra, receiver, ['take', 'start-me'], '', host);
	// The asking session ended: the question starts a request session of the asking Agent in its store.
	const asking = await request(infra, receiver, ['ask', 'start-me'], 'Why?', host);
	assert.match(asking.out, /started request session new3 of Agent work for the thread/);
	assert.deepEqual(calls.shift()?.slice(0, 4), ['start', '/stores/work', 'work', 'request']);
	assert.deepEqual(thread().sessions, { receiver: { host: 'booster', id: 'new2' }, asker: { host: 'booster', id: 'new3' } });
	await request(app, inSession(base, 'new3'), ['reply', 'start-me'], 'Because.', host);
	assert.deepEqual(calls.shift()?.slice(0, 2), ['prompt', 'new2']);
	// The session that took it ended: the next reply starts another request session for the receiver.
	await request(infra, receiver, ['ask', 'start-me'], 'And where?', host);
	assert.deepEqual(calls.shift()?.slice(0, 2), ['prompt', 'new3'], "the asker's request session lives, so the question goes there");
	end(sessions, 'new2');
	const replied = await request(app, inSession(base, 'new3'), ['reply', 'start-me'], 'Falkenstein.', host);
	assert.match(replied.out, /started request session new4 of Agent infra for the thread/);
	assert.deepEqual(thread().sessions?.receiver, { host: 'booster', id: 'new4' }, 'the new request session is written for its side');
	assert.ok(calls.every((c) => c[1] !== 'im' && c[1] !== 'wm'), 'no nudge goes to a main session');
});

test('a nudge that reaches no one is said, and the thread stays written', async () => {
	const { base, app } = machine();
	const none = await request(app, base, ['new', '--to', 'infra', '--summary', 'No host'], 'Please.', undefined);
	assert.equal(none.code, 0);
	assert.match(none.out, /no nudge to Agent infra: no session host with Agents \(booster\) on this machine; its session start lists the thread/);
	assert.equal(readThread(memoryHome(base), 'no-host').nudged, undefined, 'no nudge, no nudged time');

	const failing: AgentHost = { ...fakeHost().host, sessions: () => { throw new KalfaError('booster list -json: the core is not running'); } };
	const failed = await request(app, base, ['new', '--to', 'infra', '--summary', 'Host down'], 'Please.', failing);
	assert.equal(failed.code, 0);
	assert.match(failed.out, /no nudge to Agent infra: booster list -json: the core is not running/);

	const noStore = await request(app, base, ['new', '--to', 'infra', '--summary', 'Not listed'], 'Please.', fakeHost().host);
	assert.match(noStore.out, /no nudge to Agent infra: its store github.com\/o\/infra is not in booster's Project list/);
});

test("hops: a request made while working on a taken thread is one further; the fourth waits for the Operator's release", async () => {
	const { base, app, infra, tools } = machine();
	const { host, calls } = fakeHost([{ id: 'im', dir: infra, agent: 'infra', role: 'main' }], { 'github.com/o/infra': infra });
	const env = { app: inSession(base, 'a'), infra: inSession(base, 'i'), tools: inSession(base, 't') };
	await request(app, env.app, ['new', '--to', 'infra', '--summary', 'First'], 'x', host);
	await request(infra, env.infra, ['take', 'first'], '', host);
	const second = await request(infra, env.infra, ['new', '--to', 'tools', '--summary', 'Second'], 'x', host);
	assert.match(second.out, /hop 2, it serves first/);
	await request(tools, env.tools, ['take', 'second'], '', host);
	await request(tools, env.tools, ['new', '--to', 'work', '--summary', 'Third'], 'x', host);
	await request(app, env.app, ['take', 'third'], '', host);
	calls.length = 0;
	const fourth = await request(app, env.app, ['new', '--to', 'infra', '--summary', 'Fourth'], 'x', host);
	assert.match(fourth.out, /hop 4, it serves third/);
	assert.match(fourth.out, /it waits for the Operator \(hop 4 of a chain\): the Operator runs kalfa request release fourth/);
	assert.equal(calls.length, 0, 'a waiting request nudges no one');
	assert.equal(readThread(memoryHome(base), 'fourth').waits, 'operator');
	assert.match((await request(infra, env.infra, ['take', 'fourth'], '', host)).error ?? '', /waits for the Operator/);

	const free = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	const released = await request(free, base, ['release', 'fourth'], '', host);
	assert.match(released.out, /'fourth' is open now/);
	assert.match(released.out, /started request session new\d+ of Agent infra for the thread/);
	assert.deepEqual(calls.map((c) => c.slice(0, 4)), [['start', infra, 'infra', 'request']]);
	const after = readThread(memoryHome(base), 'fourth');
	assert.equal(after.waits, undefined);
	assert.ok(after.nudged, 'the release that reached the receiver is written as a nudge');
	assert.equal(after.messages.at(-1)?.by, 'operator');
	assert.match((await request(free, base, ['release', 'fourth'], '', host)).error ?? '', /does not wait for the Operator/);
});

test('a session that works on two threads names the one a new request serves', async () => {
	const { base, app, infra } = machine();
	const host = fakeHost().host;
	const i = inSession(base, 'i');
	await request(app, base, ['new', '--to', 'infra', '--summary', 'One'], 'x', host);
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Two'], 'x', host);
	await request(infra, i, ['take', 'one'], '', host);
	await request(infra, i, ['take', 'two'], '', host);
	assert.match((await request(infra, i, ['new', '--to', 'tools', '--summary', 'Three'], 'x', host)).error ?? '', /works on 2 threads \(one, two\); name the one this request serves with --for <id>/);
	assert.match((await request(infra, i, ['new', '--to', 'tools', '--summary', 'Three', '--for', 'two'], 'x', host)).out, /hop 2, it serves two/);
	assert.match((await request(infra, base, ['new', '--to', 'tools', '--summary', 'Four'], 'x', host)).out, /\(hop 1\)/, 'a session outside a host holds no thread');
});

test('kalfa request nudge sends again to a receiver that has not taken its thread for five minutes', async () => {
	const { base, app } = machine();
	const { host, calls, sessions } = fakeHost([{ id: 'i1', dir: '/x', agent: 'infra', role: 'main' }], { 'github.com/o/infra': '/x' });
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Old one'], 'x', host);
	calls.length = 0;
	assert.equal((await request(app, base, ['nudge'], '', host)).out, '', 'nothing is due yet');
	const path = threadPath(memoryHome(base), 'old-one');
	const thread = readThread(memoryHome(base), 'old-one');
	const old = new Date(Date.now() - RENUDGE_MS - 1000).toISOString();
	assert.equal(renudgeDue({ ...thread, nudged: old }, Date.now()), true);
	assert.equal(renudgeDue({ ...thread, nudged: old, status: 'taken' }, Date.now()), false);
	assert.equal(renudgeDue({ ...thread, nudged: old, waits: 'operator' }, Date.now()), false);
	const age = () => writeFileSync(path, readFileSync(path, 'utf8').replace(/^nudged: .*$/m, `nudged: ${old}`));
	age();
	const sent = await request(app, base, ['nudge'], '', host);
	assert.match(sent.out, /^old-one: nudged Agent infra in session new1, the one on the thread$/);
	assert.equal(calls.length, 1);
	assert.notEqual(readThread(memoryHome(base), 'old-one').nudged, old);
	// Its request session ended before it took the thread: the next nudge starts another one.
	end(sessions, 'new1');
	age();
	assert.match((await request(app, base, ['nudge'], '', host)).out, /^old-one: started request session new2 of Agent infra for the thread, with the nudge$/);
});

test('list and show, as text and as JSON', async () => {
	const { base, app, infra } = machine();
	const host = fakeHost().host;
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Listed'], 'Body text.', host);
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Gone'], 'x', host);
	await request(app, base, ['drop', 'gone', 'no'], '', host);
	assert.equal((await request(app, base, ['list'], '', host)).out, '- listed (open, work → infra): Listed');
	assert.match((await request(app, base, ['list', '--all'], '', host)).out, /- gone \(dropped, work → infra\): Gone/);
	const list = JSON.parse((await request(infra, base, ['list', '--json'], '', host)).out);
	assert.equal(list.schema, 1);
	assert.deepEqual(list.problems, []);
	assert.deepEqual(Object.keys(list.requests[0]).sort(), ['created', 'from', 'hops', 'id', 'last', 'status', 'summary', 'to']);
	assert.deepEqual(list.requests[0].last.verb, 'request');
	const shown = JSON.parse((await request(infra, base, ['show', 'listed', '--json'], '', host)).out);
	assert.equal(shown.request.messages[0].text, 'Body text.');
	assert.match((await request(infra, base, ['show', 'listed'], '', host)).out, /^listed: Listed\nAgent work asks Agent infra; open; hop 1; created .*\n\n--- request by work, .*\nBody text\.$/);
});

test('the Module must be on', async () => {
	const { base, app } = machine('[]');
	assert.match((await request(app, base, ['list'], '', fakeHost().host)).error ?? '', /the requests Module is not on here/);
});

function handlerContext(cwd: string, env: NodeJS.ProcessEnv): HandlerContext {
	return { project: loadProject(cwd), settings: loadSettings(env), env, capabilities: new Set(['context-injection']) };
}

test('the session start of an Agent lists its live threads; a worker and a session with no Agent get none', async () => {
	const { base, app, infra } = machine();
	const host = fakeHost().host;
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Take me'], 'x', host);
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Answer me'], 'x', host);
	await request(infra, base, ['take', 'answer-me'], '', host);
	await request(infra, base, ['answer', 'answer-me'], 'Done.', host);
	const start = { name: 'session.start', source: 'startup', session: 's', cwd: infra } as const;
	const handler = requestsModule.handlers['session.start'];
	const forInfra = await handler(start as never, handlerContext(infra, base));
	assert.equal(forInfra?.context, ['Request threads of Agent infra (the request skill says how to work them; kalfa request show <id> reads one):', 'to take at once (kalfa request take <id>):', '- take-me (open, work → infra): Take me'].join('\n'));
	assert.equal(forInfra?.notice, 'kalfa: requests: 1 for Agent infra to take, 1 live');
	const forWork = await handler({ ...start, cwd: app } as never, handlerContext(app, base));
	assert.match(forWork?.context ?? '', /asked by Agent work, waiting for its reply or its check of the answer:\n- answer-me \(answered, work → infra\): Answer me/);
	assert.equal(await handler(start as never, handlerContext(infra, { ...base, KALFA_AGENT_ROLE: 'worker' })), undefined);
	const free = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	assert.equal(await handler({ ...start, cwd: free } as never, handlerContext(free, base)), undefined);

	// Where booster starts a request session per thread, the list is for the Operator's view.
	const hosted = await sessionStartHandler(() => host)(start as never, handlerContext(infra, base));
	assert.equal(
		hosted?.context,
		[
			'Request threads of Agent infra (the request skill says how to work them; kalfa request show <id> reads one):',
			"Each has its own request session, which booster nudges; work one here only when the Operator asks.",
			'not taken yet (kalfa request nudge sends again to its request session):',
			'- take-me (open, work → infra): Take me',
		].join('\n'),
	);
});

test('a request session is told how to work its thread, and which threads are its own', async () => {
	const { base, app, infra } = machine();
	const { host } = fakeHost([], { 'github.com/o/infra': infra });
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Mine'], 'x', host);
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Other'], 'x', host);
	const own = { ...inSession(base, 'new0'), KALFA_AGENT_ROLE: 'request' };
	const start = { name: 'session.start', source: 'startup', session: 's', cwd: infra } as const;
	const handler = sessionStartHandler(() => host);
	assert.equal(
		(await handler(start as never, handlerContext(infra, own)))?.context,
		[requestSessionLine('infra'), 'The threads of this session (kalfa request show <id> reads one):', '- mine (open, work → infra): Mine'].join('\n'),
	);
	await request(app, base, ['drop', 'mine', 'not', 'now'], '', host);
	assert.deepEqual(await handler(start as never, handlerContext(infra, own)), { context: requestSessionLine('infra') }, 'a finished thread is no longer its work');
	assert.match(requestSessionLine('infra'), /As the receiver, take it at once; answer a small request yourself .* give a larger one to a worker session \(kalfa request worker\)/);
});

test('a done or a drop closes only the request sessions kalfa started for the thread; a drop starts none to stop', async () => {
	const { base, app, infra } = machine();
	const { host, calls, sessions } = fakeHost(
		[
			{ id: 'w1', dir: app, agent: 'work' },
			{ id: 'i1', dir: infra, agent: 'infra', role: 'main' },
		],
		{ 'github.com/o/infra': infra },
	);
	const work = inSession(base, 'w1');
	// The Operator had the main session take this one: the main session is on the thread, and stays.
	await request(app, work, ['new', '--to', 'infra', '--summary', 'By hand'], 'x', host);
	await request(infra, inSession(base, 'i1'), ['take', 'by-hand'], '', host);
	await request(infra, inSession(base, 'i1'), ['answer', 'by-hand'], 'Done.', host);
	calls.length = 0;
	end(sessions, 'new2');
	assert.doesNotMatch((await request(app, work, ['done', 'by-hand'], '', host)).out, /closes/);
	assert.equal(calls.length, 0, 'an ended request session and the main session are not closed');

	await request(app, work, ['new', '--to', 'infra', '--summary', 'Dropped'], 'x', host);
	const receiver = readThread(memoryHome(base), 'dropped').sessions?.receiver?.id;
	end(sessions, receiver!);
	calls.length = 0;
	const dropped = await request(app, work, ['drop', 'dropped', 'not', 'needed'], '', host);
	assert.match(dropped.out, /no nudge to Agent infra: no session on the thread lives, so none has work to stop/);
	assert.equal(calls.length, 0, 'no session is started only to stop');

	await request(app, work, ['new', '--to', 'infra', '--summary', 'Stopped'], 'x', host);
	const live = readThread(memoryHome(base), 'stopped').sessions?.receiver?.id;
	calls.length = 0;
	await request(app, work, ['drop', 'stopped', 'no'], '', host);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', live], ['close', live]], 'the drop reaches its live request session, which closes after that turn');
});

test("kalfa request release is refused in an agent's shell", () => {
	const guard = requestsModule.handlers['command.before'];
	const before = (command: string) => guard({ name: 'command.before', command, session: 's', cwd: '/' } as never);
	assert.match(before('kalfa request release fourth')?.block ?? '', /kalfa request release is the Operator's/);
	assert.match(before('node dist/kalfa.mjs request   release x')?.block ?? '', /Operator's/);
	assert.equal(before('kalfa request list'), undefined);
	assert.equal(before('kalfa request take release-notes'), undefined);
});

test('the receiver notes the steps of its work; a note keeps the status and nudges no one', async () => {
	const { base, app, infra } = machine();
	const { host, calls } = fakeHost([{ id: 'w1', dir: app, agent: 'work' }]);
	await request(app, inSession(base, 'w1'), ['new', '--to', 'infra', '--summary', 'Steps'], 'Please.', host);
	assert.match((await request(infra, base, ['note', 'steps'], 'Read the code.', host)).error ?? '', /'steps' is open; note needs it taken or question/);
	await request(infra, base, ['take', 'steps'], '', host);
	calls.length = 0;
	const noted = await request(infra, base, ['note', 'steps'], 'Read the code; a worker comes next.', host);
	assert.match(noted.out, /^'steps' is taken now\.$/m);
	assert.equal(calls.length, 0, 'a note nudges no one');
	assert.match((await request(app, base, ['note', 'steps'], 'x', host)).error ?? '', /only the receiving Agent may note/);
	assert.match((await request(infra, base, ['note', 'steps'], '', host)).error ?? '', /give the step on stdin/);
	const last = readThread(memoryHome(base), 'steps').messages.at(-1);
	assert.deepEqual([last?.verb, last?.by, last?.text], ['note', 'infra', 'Read the code; a worker comes next.']);
});

/** Agent infra's request session new1 has taken the thread `id`; its store's folder in booster's Project list is a clone with an origin. */
async function takenByMain(summary: string, id: string) {
	const { base, app, infra, tools } = machine();
	const repo = cloned();
	const main = inSession(base, 'new1');
	const fake = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }], { 'github.com/o/infra': repo.main });
	await request(app, inSession(base, 'w1'), ['new', '--to', 'infra', '--summary', summary], 'Please.', fake.host);
	await request(infra, main, ['take', id], '', fake.host);
	fake.calls.length = 0;
	return { base, app, infra, tools, repo, main, ...fake };
}

const workerArgs = (id: string, repo = 'github.com/o/infra', branch = 'feat/bigger') => ['worker', id, '--repo', repo, '--branch', branch, 'Make the bigger change', '--done-when', 'the change is merged'];

test('a request session gives a taken thread to a worker: its own worktree, its Task naming the thread, its line of work, a note', async () => {
	const id = 'a-bigger-change';
	const { base, infra, repo, main, host, calls } = await takenByMain('A bigger change', id);
	const started = await request(infra, main, workerArgs(id), '', host);
	assert.equal(started.error, undefined);
	const worktree = join(repo.dir, 'proj.worktrees', 'feat-bigger');
	assert.match(started.out, /^Worktree .* on the new branch feat\/bigger from origin\/(main|master)$/m);
	assert.match(started.out, /^Task feat-bigger started: /m);
	assert.match(started.out, /^Started worker session new2 of Agent infra in .*feat-bigger on Task feat-bigger; the thread notes it\.$/m);
	assert.deepEqual(calls, [['start', worktree, 'infra', 'worker', workerPrompt('infra', { thread: id }, 'feat-bigger', 'feat/bigger')]]);

	const record = readRecord(repo.main, 'feat-bigger');
	assert.deepEqual([record?.header.thread, record?.header.branch, record?.header['done-when'], record?.header.status], [id, 'feat/bigger', 'the change is merged', 'open']);
	const line = readLine(base, { host: 'booster', id: 'new2' });
	assert.deepEqual([line?.task, line?.repo], ['feat-bigger', worktree], "the worker's Resets go on with its Task");
	const thread = readThread(memoryHome(base), id);
	assert.equal(thread.status, 'taken');
	const note = thread.messages.at(-1);
	assert.deepEqual([note?.verb, note?.by], ['note', 'infra']);
	assert.equal(note?.text, `Worker session new2 on Task feat-bigger: Make the bigger change\nDone when: the change is merged\nRepository github.com/o/infra, worktree ${worktree}, branch feat/bigger.`);
});

test('a worker start that the host refused runs again with the same Task and worktree', async () => {
	const id = 'flaky-host';
	const { infra, repo, main, host } = await takenByMain('Flaky host', id);
	const refusing = { ...host, start: () => { throw new Error('the core is down'); } };
	const failed = await request(infra, main, workerArgs(id), '', refusing);
	assert.match(failed.error ?? '', /booster could not start the worker session: the core is down\. Task feat-bigger and its worktree stay, so the same command can run again/);
	assert.equal(readThread(memoryHome(main), id).messages.at(-1)?.verb, 'take', 'no note before the worker started');
	const again = await request(infra, main, workerArgs(id), '', host);
	assert.equal(again.error, undefined);
	assert.match(again.out, /^Worktree .* exists: using it$/m);
	assert.match(again.out, /^Task feat-bigger exists for this thread: using it$/m);
	assert.equal(readRecord(repo.main, 'feat-bigger')?.header.thread, id);
});

test("a worker start is refused where its close could not report, or where the work is not this session's", async () => {
	const id = 'work-here';
	const { base, app, infra, repo, main, host } = await takenByMain('Work here', id);
	const cases: [string, NodeJS.ProcessEnv, string[], AgentHost | undefined, RegExp][] = [
		[app, base, workerArgs(id), host, /only the receiving Agent, infra, gives 'work-here' to a worker/],
		[infra, { ...main, KALFA_AGENT_ROLE: 'worker' }, workerArgs(id), host, /a worker session starts no workers: its Task is its work/],
		[infra, main, workerArgs(id, 'github.com/o/app'), host, /Agent infra does not own github\.com\/o\/app \(it owns github\.com\/o\/infra\); work in another Agent's repository is a request to that Agent/],
		[infra, main, workerArgs(id), fakeHost().host, /github\.com\/o\/infra is not in booster's Project list/],
		[infra, main, workerArgs(id), undefined, /a worker session needs a session host with Agents \(booster\)/],
		[infra, main, ['worker', id, '--repo', 'github.com/o/infra', 'No branch', '--done-when', 'x'], host, /give kalfa request worker <id> --repo <key> --branch <name>/],
	];
	for (const [cwd, env, args, h, says] of cases) assert.match((await request(cwd, env, args, '', h)).error ?? '', says, says.source);

	writeRecord(repo.main, { id: 'feat-taken', header: { schema: 1, goal: 'Other work', status: 'open', started: '2026-12-11' }, sections: [] });
	assert.match((await request(infra, main, workerArgs(id, undefined, 'feat/taken'), '', host)).error ?? '', /Task 'feat-taken' exists \(open\); name another branch/);

});

test("a worker start is refused when the requests Module is off in the worker's repository", async () => {
	const { base, app, infra } = machine('[]');
	for (const dir of [app, infra]) writeFileSync(join(dir, 'kalfa.yaml'), 'schema: 1\nmodules: [requests]\n');
	const repo = cloned();
	const main = inSession(base, 'i1');
	const { host } = fakeHost([{ id: 'i1', dir: infra, agent: 'infra', role: 'main' }], { 'github.com/o/infra': repo.main });
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Off there'], 'x', host);
	await request(infra, main, ['take', 'off-there'], '', host);
	const refused = await request(infra, main, workerArgs('off-there'), '', host);
	assert.match(refused.error ?? '', /the requests Module is not on in .*\/proj, so the worker's Task close could not report/);
});

/** What a worker that is done reads at its Task close. */
const CLOSES = 'This worker session closes once your turn has ended: do the Cleanup of the Task in this turn, and start no new work.';

/** The worker of `takenByMain`'s thread, started, with its Task closed by `close`. */
async function closedWorker(close: [string, string][]) {
	const id = 'a-bigger-change';
	const setup = await takenByMain('A bigger change', id);
	await request(setup.infra, setup.main, workerArgs(id), '', setup.host);
	setup.calls.length = 0;
	const worktree = join(setup.repo.dir, 'proj.worktrees', 'feat-bigger');
	const record = readRecord(setup.repo.main, 'feat-bigger')!;
	writeRecord(worktree, { ...record, header: { ...record.header, status: 'closed', closed: '2026-12-11' }, close: new Map(close) });
	const worker = { ...inSession(setup.base, 'new2'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' };
	const closeIn = (env: NodeJS.ProcessEnv, task = 'feat-bigger') =>
		taskCloseHandler(() => setup.host)({ name: 'task.close', task, record: record.path, session: 's', cwd: worktree } as never, handlerContext(worktree, env));
	return { ...setup, id, worktree, worker, closeIn };
}

test("a worker's Task close notes its result in the thread and nudges the session that took it", async () => {
	const { id, worktree, worker, closeIn, calls, base } = await closedWorker([
		['Done when', 'holds — merged as abc123'],
		['Done', 'The change, PR #3.'],
	]);
	const reported = await closeIn(worker);
	assert.equal(reported?.context, `Task feat-bigger's close is noted in request thread ${id}.\nnudged Agent infra in session new1, the one on the thread\n${CLOSES}`);
	assert.deepEqual(calls.pop(), ['close', 'new2'], 'a worker that is done closes its own session');
	assert.ok(promptsOf(calls).every(isAgentPrompt));
	assert.deepEqual(calls, [
		[
			'prompt',
			'new1',
			`kalfa request ${id}: the worker's Task feat-bigger closed (Done when holds). Read its result (kalfa request show ${id}; kalfa task show --handoff --task feat-bigger in ${worktree}), check it, then answer the thread with its proof (kalfa request answer ${id}), or give what is left to another worker.`,
		],
	]);
	const note = readThread(memoryHome(base), id).messages.at(-1);
	assert.deepEqual([note?.verb, note?.by], ['note', 'infra']);
	assert.equal(note?.text, `Task feat-bigger closed by its worker, in ${worktree}.\nDone when: holds — merged as abc123\nDone: The change, PR #3.`);
	assert.equal(readThread(memoryHome(base), id).status, 'taken', 'the request session answers, not the close');
});

test("a worker's close whose request session ended starts another one for the thread", async () => {
	const { id, worker, closeIn, calls, sessions, base } = await closedWorker([['Done when', 'holds — merged']]);
	end(sessions, 'new1');
	const reported = await closeIn(worker);
	assert.match(reported?.context ?? '', /started request session new\d+ of Agent infra for the thread, with the nudge/);
	assert.deepEqual(calls[0]?.slice(2, 4), ['infra', 'request']);
	assert.equal(readThread(memoryHome(base), id).sessions?.receiver?.id, sessions.at(-1)?.id, 'the new request session is written in the thread');
});

test("a worker's close reports nothing where it cannot: another Agent's session, a finished thread, a Task with no thread", async () => {
	const { app, base, id, worker, closeIn, calls, repo } = await closedWorker([['Done when', 'not met — the API is missing']]);
	const other = await closeIn({ ...worker, KALFA_AGENT: 'tools' });
	assert.match(other?.notice ?? '', /Task feat-bigger does the work of 'a-bigger-change', which Agent infra received; this session is Agent tools's, so its close is not reported there/);
	await request(app, inSession(base, 'w1'), ['drop', id, 'not', 'needed'], '', fakeHost().host);
	const dropped = await closeIn(worker);
	assert.match(dropped?.notice ?? '', /the close of Task feat-bigger is not noted in request thread a-bigger-change: 'a-bigger-change' is dropped; note needs it taken or question/);
	assert.equal(calls.length, 0);
	writeRecord(repo.main, { id: 'feat-plain', header: { schema: 1, goal: 'Plain', status: 'closed', started: '2026-12-11', closed: '2026-12-11' }, sections: [] });
	assert.equal(await closeIn(worker, 'feat-plain'), undefined);
});

/** `kalfa worker` run in `cwd`. */
async function worker(cwd: string, env: NodeJS.ProcessEnv, args: string[], host?: AgentHost) {
	const io = captureIo(cwd, env, '');
	try {
		const code = await workerCommand(() => host).run(args, io);
		return { code, out: io.stdout.join('\n'), error: undefined as string | undefined };
	} catch (error) {
		if (error instanceof KalfaError) return { code: 1, out: io.stdout.join('\n'), error: error.message };
		throw error;
	}
}

const ownArgs = (branch = 'feat/own', repo = 'github.com/o/infra') => ['--repo', repo, '--branch', branch, 'Make', 'my change', '--done-when', 'it is merged'];

/** The main session of Agent infra, i1, beside another session of it and a shell, with its repository on disk. */
function ownMachine() {
	const { base, infra, app } = machine();
	const repo = cloned();
	const { host, calls, sessions } = fakeHost(
		[
			{ id: 'i1', dir: infra, agent: 'infra', role: 'main' },
			{ id: 'i2', dir: infra },
			{ id: 'sh', dir: infra, shell: true },
		],
		{ 'github.com/o/infra': repo.main },
	);
	const main = { ...inSession(base, 'i1'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' };
	return { base, infra, app, repo, host, calls, sessions, main, worktree: join(repo.dir, 'proj.worktrees', 'feat-own') };
}

/** Starts the worker from `env`, closes its Task with `doneWhen`, and returns what its close does. */
async function ownClose(setup: ReturnType<typeof ownMachine>, env: NodeJS.ProcessEnv, doneWhen: string) {
	assert.equal((await worker(setup.infra, env, ownArgs(), setup.host)).error, undefined);
	setup.calls.length = 0;
	const record = readRecord(setup.repo.main, 'feat-own')!;
	const closed = { ...record, header: { ...record.header, status: 'closed' as const, closed: '2026-12-12' }, close: new Map([['Done when', doneWhen]]) };
	writeRecord(setup.worktree, closed);
	const id = setup.sessions.at(-1)!.id;
	const closeIn = (session: NodeJS.ProcessEnv) =>
		taskCloseHandler(() => setup.host)({ name: 'task.close', task: 'feat-own', record: record.path, session: 's', cwd: setup.worktree } as never, handlerContext(setup.worktree, session));
	return { id, closed, closeIn, worker: { ...inSession(setup.base, id), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' } };
}

test("kalfa worker gives the Operator's own work to a worker with no thread, its Task naming the session that started it", async () => {
	const { base, infra, repo, host, calls, main, worktree } = ownMachine();
	const started = await worker(infra, main, ownArgs(), host);
	assert.equal(started.error, undefined);
	assert.match(started.out, /^Started worker session new3 of Agent infra in .*feat-own on Task feat-own\.$/m);
	assert.match(started.out, /^Its Task close tells this session the result, as a later prompt: do not wait in this turn\.$/m);
	assert.deepEqual(calls, [['start', worktree, 'infra', 'worker', workerPrompt('infra', { starter: { host: 'booster', id: 'i1' } }, 'feat-own', 'feat/own')]]);
	assert.ok(promptsOf(calls).every(isAgentPrompt));
	assert.match(calls[0]![4]!, /^kalfa worker: Agent infra gives this session work the Operator asked for in session i1 as Task feat-own, in this worktree on branch feat\/own\. /);
	assert.ok(!calls[0]![4]!.includes('\n'), 'the host types the prompt, so it is one line');
	const header = readRecord(repo.main, 'feat-own')?.header;
	assert.deepEqual([header?.goal, header?.starter, header?.thread, header?.['done-when']], ['Make my change', { host: 'booster', id: 'i1' }, undefined, 'it is merged']);
	assert.equal(readLine(base, { host: 'booster', id: 'new3' })?.task, 'feat-own', "the worker's Resets go on with its Task");
});

test('kalfa worker is refused where the work or its report has no place', async () => {
	const { base, infra, repo, host, main } = ownMachine();
	const cases: [NodeJS.ProcessEnv, string[], AgentHost | undefined, RegExp][] = [
		[{ ...main, KALFA_AGENT_ROLE: 'worker' }, ownArgs(), host, /a worker session starts no workers: its Task is its work/],
		[{ ...main, KALFA_AGENT_ROLE: 'request' }, ownArgs(), host, /a request session gives its thread's work to a worker: kalfa request worker <id>/],
		[main, ownArgs('feat/own', 'github.com/o/app'), host, /Agent infra does not own github\.com\/o\/app/],
		[main, ownArgs(), undefined, /a worker session needs a session host with Agents \(booster\)/],
		[{ ...base, KALFA_AGENT: 'infra' }, ownArgs(), host, /run it in a session of booster: the worker's Task close reports to the session that starts it/],
		[main, ['--repo', 'github.com/o/infra', 'No branch', '--done-when', 'x'], host, /give --repo <key> --branch <name>/],
	];
	for (const [env, args, h, says] of cases) assert.match((await worker(infra, env, args, h)).error ?? '', says, says.source);

	writeRecord(repo.main, { id: 'feat-mine', header: { schema: 1, goal: 'My own Task', status: 'open', started: '2026-12-12' }, sections: [] });
	assert.match((await worker(infra, main, ownArgs('feat/mine'), host)).error ?? '', /Task 'feat-mine' exists \(open\); name another branch/, "a worker takes over no other session's Task");
	assert.equal((await worker(infra, main, ownArgs(), host)).error, undefined);
	assert.match((await worker(infra, main, ownArgs(), host)).error ?? '', /worker session new3 already works in .*feat-own; name another branch/);
});

test("the close of the Operator's own worker tells the session that started it, and a worker that is done closes", async () => {
	const setup = ownMachine();
	const { id, closed, closeIn, worker: own } = await ownClose(setup, setup.main, 'holds — merged as abc123');
	assert.equal((await closeIn(own))?.context, `told session i1, which started this worker, of the result\n${CLOSES}`);
	assert.deepEqual(setup.calls, [
		['prompt', 'i1', resultPrompt(closed, setup.worktree)],
		['close', id],
	]);
	assert.ok(promptsOf(setup.calls).every(isAgentPrompt));
	assert.match(setup.calls[0]![2]!, /^kalfa worker result: Task feat-own closed \(Done when holds\): Make my change\. /);

	setup.calls.length = 0;
	assert.equal(await closeIn(setup.main), undefined, 'the starting session that closes the Task itself needs no report');
	assert.deepEqual(setup.calls, []);
});

test('a worker whose Done when does not hold, or whose result reached no one, stays open', async () => {
	const notMet = ownMachine();
	const first = await ownClose(notMet, notMet.main, 'not met — the API is missing');
	assert.equal((await first.closeIn(first.worker))?.context, 'told session i1, which started this worker, of the result');
	assert.deepEqual(notMet.calls.map((c) => c[0]), ['prompt']);

	const alone = ownMachine();
	const second = await ownClose(alone, alone.main, 'holds — merged');
	end(alone.sessions, 'i1');
	const unread = await second.closeIn(second.worker);
	assert.match(unread?.notice ?? '', /the result of Task feat-own reached no session \(neither session i1 nor a main session of Agent infra lives\); its Task Record holds it/);
	assert.deepEqual(alone.calls, []);
});

test("a result whose starting session ended, or is a shell, goes to the Agent's main session", async () => {
	const ended = ownMachine();
	const first = await ownClose(ended, { ...ended.main, BOOSTER_SESSION_ID: 'i2', KALFA_AGENT_ROLE: undefined }, 'holds — merged');
	end(ended.sessions, 'i2');
	assert.match((await first.closeIn(first.worker))?.context ?? '', /^told session i1, the main session of Agent infra, of the result$/m);

	const shell = ownMachine();
	const second = await ownClose(shell, { ...shell.main, BOOSTER_SESSION_ID: 'sh', KALFA_AGENT_ROLE: undefined }, 'holds — merged');
	await second.closeIn(second.worker);
	assert.deepEqual(shell.calls[0]?.slice(0, 2), ['prompt', 'i1'], 'a prompt to a shell would run as a command');
});

test('a main session is told that each thread has its own session, with threads or without', async () => {
	const { base, app, infra } = machine();
	const main = { ...base, KALFA_AGENT_ROLE: 'main' };
	const handler = requestsModule.handlers['session.start'];
	const start = { name: 'session.start', source: 'startup', session: 's', cwd: infra } as const;
	assert.deepEqual(await handler(start as never, handlerContext(infra, main)), { context: mainSessionLine('infra') });
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Take me'], 'x', fakeHost().host);
	const listed = (await handler(start as never, handlerContext(infra, main)))?.context?.split('\n');
	assert.equal(listed?.[0], mainSessionLine('infra'));
	assert.equal(listed?.at(-1), '- take-me (open, work → infra): Take me');
	assert.match(mainSessionLine('infra'), /Each request thread gets its own request session, which takes and works it, so no request lands in this session's work; take or work a thread here only when the Operator asks/);
});

test('the session start by role: a main session and one with no role give their work to workers where the session host starts them', async () => {
	const { base, infra } = machine();
	const { host } = fakeHost();
	const start = { name: 'session.start', source: 'startup', session: 's', cwd: infra } as const;
	const contextFor = async (role: string | undefined, env: NodeJS.ProcessEnv, withHost: boolean, cwd = infra) =>
		(await sessionStartHandler(() => (withHost ? host : undefined))({ ...start, cwd } as never, handlerContext(cwd, { ...env, KALFA_AGENT_ROLE: role })))?.context;
	const hosted = inSession(base, 's1');

	assert.equal(await contextFor('main', hosted, true), `${mainSessionLine('infra')}\n${DELEGATE_LINE}`);
	assert.equal(await contextFor(undefined, hosted, true), DELEGATE_LINE);
	assert.equal(await contextFor('request', hosted, true), requestSessionLine('infra'), 'a request session still answers a small request itself');
	assert.equal(await contextFor('worker', hosted, true), undefined);

	// With no host that starts workers, kalfa worker cannot run: the session does the work itself.
	assert.equal(await contextFor('main', hosted, false), mainSessionLine('infra'));
	assert.equal(await contextFor(undefined, hosted, false), undefined);
	assert.equal(await contextFor('request', hosted, false), requestSessionLine('infra'));
	assert.equal(await contextFor('worker', hosted, false), undefined);
	// booster is on the machine, but the session runs outside it: in a plain terminal, or in Herdr.
	assert.equal(await contextFor(undefined, base, true), undefined);
	assert.equal(await contextFor(undefined, { ...base, HERDR_ENV: '1', HERDR_PANE_ID: 'p1' }, true), undefined);

	// A folder no Agent owns has no repository for a worker, also when the host names an Agent.
	const free = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	assert.equal(await contextFor(undefined, { ...hosted, KALFA_AGENT: 'infra' }, true, free), undefined);
	assert.equal(await contextFor('main', { ...hosted, KALFA_AGENT: 'infra' }, true, free), `${mainSessionLine('infra')}\n${DELEGATE_LINE}`);

	assert.match(DELEGATE_LINE, /do no implementation here, not even a small one\. Give each repository change to a worker session \(kalfa worker\), separate pieces to several workers at once, then end your turn/);
	assert.doesNotMatch(mainSessionLine('infra'), /small piece/);
});

test('a session that gives its work away still lists the threads of its Agent, after its lines', async () => {
	const { base, app, infra } = machine();
	const { host } = fakeHost([], { 'github.com/o/infra': infra });
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Take me'], 'x', host);
	const start = { name: 'session.start', source: 'startup', session: 's', cwd: infra } as const;
	const lines = (await sessionStartHandler(() => host)(start as never, handlerContext(infra, inSession(base, 's1'))))?.context?.split('\n');
	assert.equal(lines?.[0], DELEGATE_LINE);
	assert.match(lines?.[1] ?? '', /^Request threads of Agent infra/);
	assert.equal(lines?.at(-1), '- take-me (open, work → infra): Take me');
});
