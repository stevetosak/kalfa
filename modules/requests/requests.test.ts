import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { registryPath } from '../../src/core/agents.ts';
import type { AgentHost, HostAgentSession } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { memoryHome } from '../../src/core/memory/home.ts';
import type { HandlerContext } from '../../src/core/modules.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { captureIo, gitRepo, tempRepo } from '../../test/helpers.ts';
import { requestCommand } from './command.ts';
import { requestsModule } from './handlers.ts';
import { RENUDGE_MS, renudgeDue } from './nudge.ts';
import { readThread, threadPath } from './threads.ts';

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
	const host: AgentHost = {
		name: 'booster',
		sessions: () => sessions,
		folderOf: (key) => folders[key],
		start(dir, agent, role, prompt) {
			calls.push(['start', dir, agent, role, prompt]);
			const id = `new${sessions.length}`;
			sessions.push({ id, dir, agent, role });
			return id;
		},
		prompt: (id, text) => void calls.push(['prompt', id, text]),
	};
	return { host, calls, sessions };
}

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

test('a request goes through its states, each write a commit, each nudge to the other side', async () => {
	const { base, app, infra } = machine();
	const work = inSession(base, 'w1');
	const infraMain = inSession(base, 'i1');
	const { host, calls } = fakeHost(
		[
			{ id: 'w1', dir: app, agent: 'work' },
			{ id: 'i1', dir: infra, agent: 'infra', role: 'main' },
		],
		{},
	);

	const asked = await request(app, work, ['new', '--to', 'infra', '--summary', 'A database for the app'], 'What: a Postgres database.\nWhy: the app stores alarms.', host);
	assert.equal(asked.error, undefined);
	assert.match(asked.out, /^Thread a-database-for-the-app: Agent work asks Agent infra \(hop 1\)\.$/m);
	assert.match(asked.out, /nudged Agent infra in its main session i1/);
	const id = 'a-database-for-the-app';
	assert.deepEqual(calls.shift(), ['prompt', 'i1', `kalfa request ${id}: Agent work asks Agent infra: "A database for the app". Read it (kalfa request show ${id}), then take it at once: kalfa request take ${id}.`]);
	const opened = readThread(memoryHome(base), id);
	assert.equal(opened.status, 'open');
	assert.deepEqual(opened.from, { agent: 'work', session: { host: 'booster', id: 'w1' } });
	assert.ok(opened.nudged, 'a nudge that reached the receiver is written');

	const taken = await request(infra, infraMain, ['take', id], '', host);
	assert.match(taken.out, /^'a-database-for-the-app' is taken now\.$/m);
	assert.match(taken.out, /What: a Postgres database\./, 'the take shows the thread');
	assert.equal(calls.length, 0, 'a take nudges no one');

	await request(infra, infraMain, ['ask', id], 'Which region?', host);
	assert.deepEqual(calls.shift(), ['prompt', 'w1', `kalfa request ${id}: Agent infra asks a question about "A database for the app". Read it (kalfa request show ${id}), then answer it: kalfa request reply ${id}.`]);
	await request(app, work, ['reply', id], 'Falkenstein.', host);
	assert.equal(calls.shift()?.[1], 'i1', 'the reply goes to the session that took it');
	await request(infra, infraMain, ['answer', id], 'Done: commit abc123 on main; the database answers.', host);
	assert.equal(calls.shift()?.[1], 'w1', 'the answer goes to the asking session');
	const done = await request(app, work, ['done', id], '', host);
	assert.match(done.out, /is done now/);
	assert.equal(calls.length, 0, 'done nudges no one');

	const thread = readThread(memoryHome(base), id);
	assert.deepEqual(
		thread.messages.map((m) => `${m.verb} ${m.by}`),
		['request work', 'take infra', 'ask infra', 'reply work', 'answer infra', 'done work'],
	);
	assert.deepEqual(thread.taker, { host: 'booster', id: 'i1' });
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

test('a nudge finds the session on the thread, else the main session, else starts one in the store', async () => {
	const { base, app, infra } = machine();
	const work = inSession(base, 'w1');
	const { host, calls, sessions } = fakeHost([], { 'github.com/o/infra': infra, 'github.com/o/work': '/stores/work' });

	const asked = await request(app, work, ['new', '--to', 'infra', '--summary', 'Start me'], 'Please.', host);
	assert.match(asked.out, /started the main session new0 of Agent infra with the nudge/);
	assert.deepEqual(calls.shift()?.slice(0, 4), ['start', infra, 'infra', 'main']);

	await request(infra, inSession(base, 'new0'), ['take', 'start-me'], '', host);
	// The asking session ended: the question goes to the asking Agent's main session, started in its store.
	await request(infra, inSession(base, 'new0'), ['ask', 'start-me'], 'Why?', host);
	assert.deepEqual(calls.shift()?.slice(0, 4), ['start', '/stores/work', 'work', 'main']);
	// Now work's main session lives, and a later answer goes there.
	assert.equal(sessions.length, 2);
	await request(app, work, ['reply', 'start-me'], 'Because.', host);
	assert.deepEqual(calls.shift()?.slice(0, 2), ['prompt', 'new0']);
	await request(infra, inSession(base, 'new0'), ['answer', 'start-me'], 'Done.', host);
	assert.deepEqual(calls.shift()?.slice(0, 2), ['prompt', 'new1']);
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
	const { host, calls } = fakeHost([{ id: 'im', dir: infra, agent: 'infra', role: 'main' }]);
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
	assert.match(released.out, /nudged Agent infra in its main session im/);
	assert.deepEqual(calls.map((c) => c.slice(0, 2)), [['prompt', 'im']]);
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
	const { host, calls } = fakeHost([{ id: 'i1', dir: '/x', agent: 'infra', role: 'main' }]);
	await request(app, base, ['new', '--to', 'infra', '--summary', 'Old one'], 'x', host);
	calls.length = 0;
	assert.equal((await request(app, base, ['nudge'], '', host)).out, '', 'nothing is due yet');
	const path = threadPath(memoryHome(base), 'old-one');
	const thread = readThread(memoryHome(base), 'old-one');
	const old = new Date(Date.now() - RENUDGE_MS - 1000).toISOString();
	assert.equal(renudgeDue({ ...thread, nudged: old }, Date.now()), true);
	assert.equal(renudgeDue({ ...thread, nudged: old, status: 'taken' }, Date.now()), false);
	assert.equal(renudgeDue({ ...thread, nudged: old, waits: 'operator' }, Date.now()), false);
	writeFileSync(path, readFileSync(path, 'utf8').replace(/^nudged: .*$/m, `nudged: ${old}`));
	const sent = await request(app, base, ['nudge'], '', host);
	assert.match(sent.out, /^old-one: nudged Agent infra in its main session i1$/);
	assert.equal(calls.length, 1);
	assert.notEqual(readThread(memoryHome(base), 'old-one').nudged, old);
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
});

test("kalfa request release is refused in an agent's shell", () => {
	const guard = requestsModule.handlers['command.before'];
	const before = (command: string) => guard({ name: 'command.before', command, session: 's', cwd: '/' } as never);
	assert.match(before('kalfa request release fourth')?.block ?? '', /kalfa request release is the Operator's/);
	assert.match(before('node dist/kalfa.mjs request   release x')?.block ?? '', /Operator's/);
	assert.equal(before('kalfa request list'), undefined);
	assert.equal(before('kalfa request take release-notes'), undefined);
});
