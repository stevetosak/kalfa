// The meter: the levels, the idle guard, the handler, the prices, the usage
// report, the Claude context probe and the status-line tap.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../../src/adapters/claude/adapter.ts';
import { loadSessions } from '../../src/adapters/claude/transcript.ts';
import { registryPath } from '../../src/core/agents.ts';
import { memoryHome } from '../../src/core/memory/homes.ts';
import { checkLimits } from '../../src/core/usage-limits.ts';
import type { LastRequest } from '../../src/core/usage.ts';
import { handlerContext } from '../../test/fakes.ts';
import { gitRepo, pathOf, tempDir } from '../../test/helpers.ts';
import { COMPACT_AT, GUARD_FROM, IDLE_MS, REPEAT_EVERY } from './budget.ts';
import { decide, type GuardInput, meterLevel, onlyMonitorExpiry, parseMeter } from './guard.ts';
import { freshStart, meterModule } from './handlers.ts';
import { carryCost, requestCost, rewriteCost } from './pricing.ts';
import { cacheWrites, report, wakeups } from './report.ts';
import { putRecord } from '../../test/task-fixtures.ts';

const NOW = Date.parse('2026-10-04T13:30:00Z');
const usage = { input: 0, output: 0, cacheWrite: { '5m': 0, '1h': 0 }, cacheRead: 0 };
const last = (context: number, minutesAgo: number): LastRequest => ({ id: 'r', at: NOW - minutesAgo * 60_000, model: 'claude-opus-5-5', usage, context, trigger: 'tool-result', tools: [], ttl: '1h' });
const input = (over: Partial<GuardInput>): GuardInput => ({
	event: 'prompt',
	prompt: 'what next?',
	last: last(300_000, 140),
	now: NOW,
	state: { level: 0 },
	compactAt: COMPACT_AT,
	fresh: () => 'Task t is open.',
	withOperator: () => false,
	...over,
});
const note = (input: GuardInput) => {
	const { verdict } = decide(input);
	return verdict.action === 'allow' ? verdict.note : undefined;
};
const EXPIRY = '<task-notification>\n<summary>Monitor event: "build"</summary>\n<event>[Monitor expired after 30m with 3 events delivered. Re-arm it if you still need the watch.]</event>\n</task-notification>';
const tool = { event: 'tool' as const, tool: 'Bash', durationMs: 50 };

test('meter levels: none below the compact point, then one per REPEAT_EVERY from 50k past it; none when off', () => {
	assert.equal(meterLevel(COMPACT_AT - 1, COMPACT_AT), 0);
	assert.equal(meterLevel(COMPACT_AT, COMPACT_AT), 1);
	assert.equal(meterLevel(COMPACT_AT + 50_000, COMPACT_AT), 2);
	assert.equal(meterLevel(COMPACT_AT + 50_000 + REPEAT_EVERY, COMPACT_AT), 3);
	assert.equal(meterLevel(900_000, null), 0);
});

test('the meter speaks once per level, and counts again after the context shrank', () => {
	const at160 = input({ ...tool, last: last(160_000, 1) });
	const first = decide(at160);
	assert.match(note(at160) ?? '', /160k tokens \(compact point 150k\)[\s\S]*kalfa planner section close[\s\S]*do not ask them to[\s\S]*Do not hand off/);
	assert.equal(note({ ...at160, state: first.state }), undefined);
	const past = decide(input({ ...tool, last: last(210_000, 1), state: first.state }));
	assert.match(past.verdict.action === 'allow' ? (past.verdict.note ?? '') : '', /past the compact point[\s\S]*Do not ask the Operator to compact/);
	assert.equal(decide(input({ ...tool, last: last(70_000, 1), state: past.state })).state.level, 0);
	assert.match(note(input({ ...tool, last: last(260_000, 1), compactAt: 250_000 })) ?? '', /compact point 250k/, 'the project moves the compact point');
});

test('/meter sets the compact point for one session and is never sent', () => {
	const meter = (prompt: string, state: GuardInput['state'] = { level: 0 }, context = 154_000) => decide(input({ prompt, last: last(context, 1), state }));
	const off = meter('/meter off');
	assert.deepEqual(off.verdict, { action: 'block', quiet: true, reason: 'Context meter: off for this session: no context notes to the agent. The idle guard stays on. The context is 154k tokens.' });
	assert.equal(note(input({ ...tool, last: last(400_000, 1), state: off.state })), undefined);

	const raised = meter('/meter 300k');
	assert.equal(raised.state.compactAt, 300_000);
	assert.equal(note(input({ ...tool, last: last(250_000, 1), state: raised.state })), undefined);
	assert.match(note(input({ ...tool, last: last(310_000, 1), state: raised.state })) ?? '', /310k tokens \(compact point 300k\)/);

	const on = meter('/meter on', { level: 0, compactAt: null }, 160_000);
	assert.deepEqual([on.state.compactAt, on.state.level], [COMPACT_AT, 1], 'turned on past the compact point, the current level counts as told');
	assert.match(meter('/meter', raised.state).verdict.action === 'block' ? (meter('/meter', raised.state).verdict as { reason: string }).reason : '', /compact point 300k/);
	assert.match(parseMeter('/meter lots', COMPACT_AT)?.error ?? '', /off, on, auto, or a compact point/);
	assert.match(parseMeter('/meter 80k', COMPACT_AT)?.error ?? '', /100k or more/);
	assert.equal(parseMeter('/metering', COMPACT_AT), undefined);
	assert.equal(parseMeter('please /meter off', COMPACT_AT), undefined);
});

test('a typed prompt into a cold, large session is held once; sending it again goes through', () => {
	const held = decide(input({}));
	assert.match(held.verdict.action === 'block' ? held.verdict.reason : '', /idle 2 h 20 min[\s\S]*300k tokens[\s\S]*\$2\.40[\s\S]*Task t is open\./);
	assert.equal(held.verdict.action === 'block' && held.verdict.quiet, false);
	assert.equal(decide(input({ state: held.state })).verdict.action, 'allow');
});

test("another session's prompt goes through a cold, large session, which has no one there to send it again", () => {
	for (const prompt of ['kalfa request a-database: Agent infra answered "A database". Check its proof.', 'kalfa worker result: Task feat-own closed (Done when holds): Make my change.', 'kalfa worker: Agent infra gives this session work.', 'kalfa orchestrator: Agent infra gives this session work with several parts.']) {
		assert.equal(decide(input({ prompt })).verdict.action, 'allow', prompt);
	}
	for (const prompt of ['kalfa request list shows nothing, why?', 'kalfa agents request list shows nothing, why?', 'kalfa agents worker is slow: look at it', 'kalfa agents orchestrator did what?']) assert.equal(decide(input({ prompt })).verdict.action, 'block', `the Operator's own words: ${prompt}`);
});

test('notifications, slash commands and a scheduled loop go through; a Monitor expiry is dropped quietly', () => {
	for (const prompt of ['<task-notification>\n<event>build failed</event>\n</task-notification>', '/close-task section', '<<autonomous-loop-dynamic>>']) {
		assert.equal(decide(input({ prompt })).verdict.action, 'allow', prompt);
	}
	const dropped = decide(input({ prompt: EXPIRY }));
	assert.equal(dropped.verdict.action === 'block' && dropped.verdict.quiet, true);
	assert.equal(dropped.state.guardedFor, undefined, 'the Operator has seen nothing yet');
	assert.equal(onlyMonitorExpiry(EXPIRY.replace('</task-notification>', '<event>Error</event>\n</task-notification>')), false);
	assert.equal(onlyMonitorExpiry('[Monitor expired after 30m]'), false);
});

/** The first tool result of the turn that `prompt` began, `seconds` later, while the transcript still ends before the pause. */
const firstTool = (prompt: GuardInput, seconds = 5) => decide({ ...prompt, ...tool, prompt: undefined, now: prompt.now + seconds * 1000, state: decide(prompt).state });

test('the first tool result of a turn that a passing prompt began does not stop it while the transcript still ends before the pause', () => {
	const passing: [string, Partial<GuardInput>][] = [
		["a worker's result", { prompt: 'kalfa worker result: Task feat-own closed (Done when holds): Make my change.' }],
		["a request's nudge", { prompt: 'kalfa request a-database: Agent infra answered "A database". Check its proof.' }],
		["a worker's first prompt", { prompt: 'kalfa worker: Agent infra gives this session work.' }],
		['a notification', { prompt: '<task-notification>\n<event>build failed</event>\n</task-notification>' }],
		['a scheduled prompt', { prompt: '<<autonomous-loop-dynamic>>' }],
		['a slash command', { prompt: '/close-task section' }],
		["the Operator's own in a session that waits for it", { withOperator: () => true }],
	];
	for (const [name, over] of passing) {
		const prompt = input({ ...over, last: last(300_000, 575) });
		assert.equal(decide(prompt).verdict.action, 'allow', name);
		assert.equal(firstTool(prompt).verdict.action, 'allow', name);
	}
	const within = input({ last: last(300_000, 59.9) });
	assert.equal(firstTool(within, 30).verdict.action, 'allow', 'a prompt within the hour, whose first tool ends past it');
});

test('a tool that waited an hour for the Operator still ends a turn that a passing prompt began', () => {
	const prompt = input({ prompt: 'kalfa worker result: Task feat-own closed (Done when holds): Make my change.' });
	const { state } = decide(prompt);
	const late = { ...prompt, event: 'tool' as const, prompt: undefined, now: NOW + 90 * 60_000, state };
	assert.equal(decide({ ...late, tool: 'AskUserQuestion', durationMs: 90 * 60_000 }).verdict.action, 'stop', 'an answer');
	assert.equal(decide({ ...late, tool: 'Bash', durationMs: 2_000 }).verdict.action, 'stop', 'an approval');
	assert.equal(decide(input({ now: late.now, state })).verdict.action, 'block', 'the hold is back after the next hour');
});

test('a prompt the guard held or dropped begins no turn', () => {
	for (const prompt of ['what next?', EXPIRY, '/meter']) assert.equal(decide(input({ prompt })).state.promptAt, undefined, prompt);
});

test('the guard is quiet within the hour and below GUARD_FROM', () => {
	assert.equal(decide(input({ last: last(300_000, 59) })).verdict.action, 'allow');
	assert.equal(decide(input({ last: last(GUARD_FROM - 1, 300) })).verdict.action, 'allow');
});

test('a late answer or approval ends the turn; a long tool run does not', () => {
	const late = { event: 'tool' as const, last: last(300_000, 90) };
	assert.equal(decide(input({ ...late, tool: 'AskUserQuestion', durationMs: 90 * 60_000 })).verdict.action, 'stop');
	assert.equal(decide(input({ ...late, tool: 'Bash', durationMs: 2_000 })).verdict.action, 'stop', 'approved 90 min late');
	assert.equal(decide(input({ ...late, tool: 'Agent', durationMs: 89 * 60_000 })).verdict.action, 'allow', 'the time was work');
	for (const tool of ['AskUserQuestion', 'Bash']) assert.equal(decide(input({ ...late, tool, durationMs: 2_000, withOperator: () => true })).verdict.action, 'allow', `the session waits for the Operator's words: ${tool}`);
	assert.equal(decide(input({ prompt: EXPIRY, withOperator: () => true })).verdict.action, 'block', 'an expiry notice is nobody\'s word');
	assert.equal(decide(input({ ...late, tool: 'Agent' })).verdict.action, 'allow', 'no duration: cannot tell');
	const stopped = decide(input({ ...late, tool: 'AskUserQuestion', durationMs: IDLE_MS }));
	assert.equal(decide(input({ last: late.last, state: stopped.state, prompt: 'go on' })).verdict.action, 'allow', 'typing after the pause goes on');
});

/** A transcript with one request of `context` tokens, `minutesAgo` minutes ago. */
function transcript(context: number, minutesAgo = 1, lines: object[] = []): string {
	const path = join(tempDir(), 's.jsonl');
	const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
	const request = { type: 'assistant', requestId: 'r1', timestamp: at, message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: context - 10, output_tokens: 1 } } };
	writeFileSync(path, [...lines, request].map((l) => JSON.stringify(l)).join('\n') + '\n');
	return path;
}

test('the handler reads the session through the Adapter, keeps its state in the cache, and skips subagents', async () => {
	const env = { HOME: tempDir() };
	const context = { ...handlerContext(['meter']), env, usage: claudeAdapter.usage };
	const event = (path: string, extra = {}) => ({ harness: 'claude', cwd: '/', name: 'tool.after' as const, tool: 'Bash', durationMs: 10, sessionId: 's1', transcript: path, ...extra });
	const path = transcript(160_000);
	assert.match((await meterModule.handlers['tool.after'](event(path), context))?.context ?? '', /160k tokens/);
	assert.equal(await meterModule.handlers['tool.after'](event(path), context), undefined, 'said once');
	assert.ok(existsSync(join(env.HOME, '.cache', 'kalfa', 'meter', 's1.json')));
	assert.equal(await meterModule.handlers['tool.after'](event(path, { sessionId: 's2', subagent: true }), context), undefined);
	const stopped = await meterModule.handlers['tool.after'](event(transcript(300_000, 90), { sessionId: 's3', tool: 'AskUserQuestion', durationMs: 90 * 60_000 }), context);
	assert.match(stopped?.stop ?? '', /Paused before the next request[\s\S]*\/clear starts a fresh, small session/);
	const project = { ...context, project: { root: '/r', file: { schema: 1 as const, modules: ['meter'], plans: [], settings: { meter: { 'compact-at': 50_000 } } } } };
	await assert.rejects(Promise.resolve().then(() => meterModule.handlers['tool.after'](event(path, { sessionId: 's4' }), project)), /settings\.meter \(kalfa\.yaml or the machine settings\): compact-at/);
});

/** A repository of Agent infra on a machine with booster; `session` is the environment of a booster session with a role. */
function agentRepo() {
	const home = tempDir();
	const bin = tempDir();
	writeFileSync(join(bin, 'booster'), '#!/bin/sh\n', { mode: 0o755 });
	const root = gitRepo();
	execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@github.com:o/infra.git']);
	const base: NodeJS.ProcessEnv = { HOME: home, PATH: `${bin}:${process.env.PATH}` };
	mkdirSync(memoryHome(base), { recursive: true });
	writeFileSync(registryPath(memoryHome(base)), 'schema: 1\nagents:\n  infra:\n    store: github.com/o/infra\n');
	return { base, root, session: (role?: string): NodeJS.ProcessEnv => ({ ...base, BOOSTER_SESSION_ID: 'b1', BOOSTER_SOCKET: '/run/booster.sock', KALFA_AGENT_ROLE: role }) };
}

test("the Operator's typed prompt and their late answer pass a cold session that waits for their words, with the first tool result after a prompt; other sessions still hold and stop them", async () => {
	const { base, root, session } = agentRepo();
	const free = gitRepo();
	const path = transcript(300_000, 575);
	let count = 0;
	const inTurn = (env: NodeJS.ProcessEnv, cwd: string) => ({
		context: { ...handlerContext(['meter'], cwd), env, usage: claudeAdapter.usage },
		event: { harness: 'claude', cwd, sessionId: `t${count++}`, transcript: path },
	});
	const turn = async (env: NodeJS.ProcessEnv, prompt = 'what next?', cwd = root) => {
		const { context, event } = inTurn(env, cwd);
		const typed = await meterModule.handlers['prompt.submit']({ ...event, name: 'prompt.submit', prompt }, context);
		if (typed?.block) return typed.block;
		const first = await meterModule.handlers['tool.after']({ ...event, name: 'tool.after', tool: 'Bash', durationMs: 10 }, context);
		return first?.stop ?? 'passed';
	};
	/** A tool that ends after the Operator answered it, or approved it, hours later. */
	const late = async (env: NodeJS.ProcessEnv, tool: string, cwd = root) => {
		const { context, event } = inTurn(env, cwd);
		const durationMs = tool === 'Bash' ? 2_000 : 570 * 60_000;
		return (await meterModule.handlers['tool.after']({ ...event, name: 'tool.after', tool, durationMs }, context))?.stop ?? 'passed';
	};
	for (const role of ['main', undefined, 'worker', 'orchestrator']) {
		assert.equal(await turn(session(role)), 'passed', `a prompt, role ${role}`);
		assert.equal(await late(session(role), 'AskUserQuestion'), 'passed', `an answer, role ${role}`);
		assert.equal(await late(session(role), 'Bash'), 'passed', `an approval, role ${role}`);
	}
	const others: [string, NodeJS.ProcessEnv, string][] = [
		['a request session', session('request'), root],
		['a worker outside its host', { ...base, KALFA_AGENT_ROLE: 'worker' }, root],
		['a plain terminal', base, root],
		['Herdr, which starts no Agent sessions', { ...base, HERDR_ENV: '1', HERDR_PANE_ID: 'p1' }, root],
		['a repository no Agent owns', session(), free],
	];
	for (const [what, env, cwd] of others) {
		assert.match(await turn(env, 'what next?', cwd), /^Not sent/, what);
		for (const tool of ['AskUserQuestion', 'Bash']) assert.match(await late(env, tool, cwd), /^Paused before the next request/, `${what}, ${tool}`);
	}
	assert.equal(await turn(session(), 'look at this\n\nkalfa worker result: Task feat-own closed.'), 'passed', "a result behind the Operator's draft is theirs");

	for (const role of ['main', 'request', 'worker']) assert.equal(await turn(session(role), 'kalfa request a-database: Agent infra answered "A database".'), 'passed', `a kalfa prompt in a ${role} session`);
});

test('API-equivalent prices: Opus 5.5 with an hour-long write; an unknown model costs nothing', () => {
	const u = { input: 2, output: 100, cacheWrite: { '5m': 0, '1h': 1_000_000 }, cacheRead: 1_000_000 };
	const cost = requestCost('claude-opus-5-5', u);
	assert.deepEqual([cost.read, cost.write, cost.output], [0.2, 8, 100 * 20e-6]);
	assert.equal(requestCost('<synthetic>', u).total, 0);
	assert.equal(rewriteCost('claude-sonnet-5-5', 1_000_000, '5m'), 2.5);
	assert.equal(carryCost('claude-haiku-4-5-20251001', 1_000_000), 0.1);
});

test('the idle guard offers the open Task of the branch, else a fresh session', () => {
	const root = gitRepo({ '.gitignore': '.kalfa/\n' });
	execFileSync('git', ['-C', root, 'checkout', '-q', '-b', 'feat/x']);
	const project = { root, file: undefined };
	const env = { HOME: tempDir() };
	assert.equal(freshStart(project, env), '/clear starts a fresh, small session.');
	putRecord(root, { id: 'feat-x', header: { schema: 1, goal: 'g', status: 'open', started: '2026-10-27' }, sections: [] }, env);
	assert.match(freshStart(project, env), /^Task feat-x is open: record the Section with `kalfa planner section close`, then \/clear shows its brief and "continue" loads its Handoff/);
	assert.equal(freshStart(undefined, env), '/clear starts a fresh, small session.');
});

test('the usage report sums the sessions of the projects folder', () => {
	const root = tempDir();
	mkdirSync(join(root, '-home-op-Projects-Active-kalfa', 's1', 'subagents'), { recursive: true });
	const at = '2026-10-27T10:00:00Z';
	const line = (id: string, input: number) => JSON.stringify({ type: 'assistant', requestId: id, timestamp: at, message: { model: 'claude-opus-5-5', usage: { input_tokens: input, output_tokens: 1000 } } });
	writeFileSync(join(root, '-home-op-Projects-Active-kalfa', 's1.jsonl'), `${JSON.stringify({ type: 'user', message: { content: 'hi' } })}\n${line('a', 1_000_000)}\n`);
	writeFileSync(join(root, '-home-op-Projects-Active-kalfa', 's1', 'subagents', 'x.jsonl'), `${line('b', 1_000_000)}\n`);
	const sessions = loadSessions(root, Date.parse('2026-10-27'));
	assert.deepEqual(sessions.map((s) => [s.project, s.agent ?? 'main']), [['kalfa', 'main'], ['kalfa', 'subagent']]);
	const parts = report(sessions);
	assert.equal(parts[0]?.title, 'Total $8.04 API-equivalent, 2 requests, 1 main sessions');
	assert.deepEqual(parts[1]?.rows?.find(([label]) => label === 'main sessions'), ['main sessions', '$4.02', '50%', '1 requests']);
	assert.equal(loadSessions(root, Date.parse('2026-10-28')).length, 0);
	assert.deepEqual(report([]), [{ title: 'No requests in this period' }]);
});

test('the usage report names what woke the model, tells session starts from rewrites, and names a subagent by its meta file', () => {
	const root = tempDir();
	const project = join(root, '-home-op-Projects-Active-demo');
	mkdirSync(join(project, 'abc12345', 'subagents'), { recursive: true });
	const request = (id: string, at: string, read: number, write: number, extra = {}) =>
		JSON.stringify({ type: 'assistant', requestId: id, timestamp: at, message: { model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: read, cache_creation_input_tokens: write, cache_creation: { ephemeral_1h_input_tokens: write } } }, ...extra });
	const user = (content: unknown) => JSON.stringify({ type: 'user', message: { content } });
	writeFileSync(
		join(project, 'abc12345.jsonl'),
		[
			user('Go on with the Task'),
			request('r1', '2026-10-27T10:00:00Z', 0, 60_000),
			user([{ type: 'tool_result', content: 'ok' }]),
			request('r2', '2026-10-27T10:00:10Z', 60_000, 1_000),
			user('<task-notification>\n<event>[Monitor expired after 30m]</event>\n</task-notification>'),
			request('r3', '2026-10-27T12:30:00Z', 0, 61_000),
		].join('\n'),
	);
	writeFileSync(join(project, 'abc12345', 'subagents', 'agent-x.jsonl'), request('s1', '2026-10-27T10:00:05Z', 50_000, 2_000, { isSidechain: true }));
	writeFileSync(join(project, 'abc12345', 'subagents', 'agent-x.meta.json'), JSON.stringify({ name: 'reviewer' }));
	const sessions = loadSessions(root);
	assert.deepEqual(sessions.map((s) => [s.project, s.agent, s.requests.length]), [['demo', undefined, 3], ['demo', 'reviewer', 1]]);
	assert.match(wakeups(sessions).rows!.join('\n'), /task notification/);
	const { lines = [], items = [] } = cacheWrites(sessions);
	assert.match(lines[0]!, /^Session starts: 1 wrote/);
	assert.match(lines[1]!, /^Rewrites after a pause past the cache lifetime: 1,/);
	assert.deepEqual(items.map(({ facts }) => facts?.at(-1)), ['after 150 min']);
	const top = report(sessions).at(-1)!;
	assert.match(top.title, /main sessions that cost most/);
	assert.equal(top.items?.[0]?.text, 'demo: Go on with the Task');
});

const hasJq = (() => {
	try {
		execFileSync('jq', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();
const adapterScript = (name: string) => resolve(import.meta.dirname, '../../src/adapters/claude', name);

test('the Claude context probe prints the last request, 0 for a subagent, nothing it cannot read', { skip: !hasJq && 'jq is not installed' }, () => {
	const probe = (payload: object) => execFileSync('bash', [adapterScript('context-probe.sh')], { input: JSON.stringify(payload), encoding: 'utf8' }).trim();
	const path = transcript(123_456);
	assert.equal(probe({ transcript_path: path }), '123456');
	assert.equal(probe({ transcript_path: path, agent_id: 'a1' }), '0');
	assert.equal(probe({ transcript_path: '/nonexistent' }), '0');
	const empty = join(tempDir(), 'e.jsonl');
	writeFileSync(empty, '{"type":"user"}\n');
	assert.equal(probe({ transcript_path: empty }), '', 'no request yet: Node decides');
});

test('the status-line tap saves the limits where the Core reads them and hands the input on', { skip: !hasJq && 'jq is not installed' }, () => {
	const env = { ...process.env, HOME: tempDir(), XDG_CACHE_HOME: '' };
	const status = JSON.stringify({ model: 'x', rate_limits: { five_hour: { used_percentage: 91, resets_at: 1 }, seven_day: { used_percentage: 3 } } });
	const out = execFileSync('bash', [adapterScript('status-tap.sh'), 'cat'], { input: status, encoding: 'utf8', env });
	assert.equal(out, status);
	const file = join(env.HOME, '.cache', 'kalfa', 'usage-limits.json');
	assert.match(JSON.stringify(checkLimits(file)), /five_hour at 91%/);
	assert.ok(JSON.parse(readFileSync(file, 'utf8')).savedAt > 0);
});

test('without jq the probe prints nothing, so Node decides, and the tap still hands the input on to the status line', () => {
	const env = { HOME: tempDir(), PATH: pathOf('bash', 'cat') };
	const run = (script: string, args: string[], input: string) => execFileSync('bash', [adapterScript(script), ...args], { input, encoding: 'utf8', env });
	for (const what of ['size', 'session']) assert.equal(run('context-probe.sh', [what], JSON.stringify({ session_id: 's', transcript_path: transcript(5) })), '', what);
	const status = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 91 } } });
	assert.equal(run('status-tap.sh', ['cat'], status), status);
	assert.equal(existsSync(join(env.HOME, '.cache', 'kalfa', 'usage-limits.json')), false);
});
