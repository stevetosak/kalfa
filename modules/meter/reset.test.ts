// Auto mode: the setting and the /meter switch, the note at a large context,
// the session start line, the logical points that start a Reset (a Section
// close with --switch, a Task close; each goes on unless --wait), the first prompt after it,
// the waiter's steps against a fake host, and the Resets part of the usage
// report.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../../src/adapters/claude/adapter.ts';
import type { CoreEvent } from '../../src/core/events.ts';
import type { LastRequest, SessionUsage } from '../../src/core/usage.ts';
import { handlerContext } from '../../test/fakes.ts';
import { gitRepo, tempDir } from '../../test/helpers.ts';
import { COMPACT_AT, LARGE_AT, LARGE_EVERY, RESET_FROM } from './budget.ts';
import { decide, type GuardInput } from './guard.ts';
import { writeRecord } from '../../src/core/task-record.ts';
import { meterModule, type ResetDeps, sectionClose, taskClose } from './handlers.ts';
import type { HostDriver } from './host.ts';
import { resets } from './report.ts';
import { claimPending, readResets, type ResetJob, runReset, takeHandoff } from './reset.ts';
import { readState, stateDir, writeState } from './state.ts';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const usage = { input: 0, output: 0, cacheWrite: { '5m': 0, '1h': 0 }, cacheRead: 0 };
const last = (context: number): LastRequest => ({ id: 'r', at: NOW - 60_000, model: 'claude-opus-5-5', usage, context, trigger: 'tool-result', tools: [], ttl: '1h' });
const input = (over: Partial<GuardInput>): GuardInput => ({ event: 'prompt', prompt: 'x', last: last(120_000), now: NOW, state: { level: 0 }, compactAt: COMPACT_AT, fresh: () => '', ...over });

test('/meter auto works only in a session host, keeps the compact point, and off or on end it, also over the setting', () => {
	const outside = decide(input({ prompt: '/meter auto' }));
	assert.match((outside.verdict as { reason: string }).reason, /no host runs this session/);
	assert.equal(outside.state.auto, undefined);
	const on = decide(input({ prompt: '/meter auto', host: true, state: { level: 1, compactAt: 200_000 } }));
	assert.deepEqual(on.state, { level: 0, compactAt: 200_000, auto: true });
	assert.equal(decide(input({ prompt: '/meter 300k', state: on.state })).state.auto, true, 'a new compact point keeps it');
	const off = decide(input({ prompt: '/meter on', host: true, autoDefault: true, state: on.state }));
	assert.equal(off.state.auto, false, 'stored, so the setting does not turn it on again');
	assert.match((off.verdict as { reason: string }).reason, /compact point 150k/);
	assert.equal(decide(input({ prompt: '/meter off', state: on.state })).state.auto, false);
	const shown = decide(input({ prompt: '/meter', host: true, autoDefault: true }));
	assert.match((shown.verdict as { reason: string }).reason, /Auto mode for this session: from 100k a Section close where the agent marks a work switch, a Task close or `kalfa meter reset` resets it/);
	assert.match((decide(input({ prompt: '/meter', autoDefault: true })).verdict as { reason: string }).reason, /compact point 150k/, 'the setting does nothing without a host');
});

test('no meter note asks the Operator to compact; in Auto mode only a large context gets a note, again every LARGE_EVERY', () => {
	const note = (context: number, level: number, over: Partial<GuardInput> = { host: true, autoDefault: true }) => {
		const { verdict } = decide(input({ event: 'tool', tool: 'Bash', durationMs: 1, last: last(context), state: { level }, ...over }));
		return verdict.action === 'allow' ? (verdict.note ?? '') : '';
	};
	assert.equal(note(COMPACT_AT + 60_000, 0), '', 'past the old compact point: nothing');
	assert.match(note(LARGE_AT, 0), /300k tokens \(Auto mode\)[\s\S]*fine while the work needs its details[\s\S]*--switch[\s\S]*Never ask the Operator to compact/);
	assert.equal(note(LARGE_AT + 10_000, 1), '', 'told once per level');
	assert.match(note(LARGE_AT + LARGE_EVERY, 1), /400k tokens/);
	const outside = [note(COMPACT_AT + 1, 0, { host: false, autoDefault: true }), note(COMPACT_AT + 60_000, 1, { host: false })];
	assert.match(outside[0]!, /close a Section at each logical end[\s\S]*do not ask them to/i, 'without a host: the size and the Task Record');
	assert.match(outside[1]!, /past the compact point[\s\S]*Do not ask the Operator to compact/);
	assert.match(note(COMPACT_AT + 1, 0, { host: true, autoDefault: true, state: { level: 0, auto: false } }), /Close a Section/, '/meter on ended Auto mode');
	for (const text of outside) assert.doesNotMatch(text, /remind the operator|run \/compact/i);
});

/** A PATH with a program of each name that does nothing. */
function fakePrograms(...names: string[]): string {
	const bin = tempDir();
	for (const name of names) writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o755 });
	return bin;
}

const boosterEnv = (session = 'b1') => ({ HOME: tempDir(), BOOSTER_SESSION_ID: session, BOOSTER_SOCKET: '/run/booster.sock', PATH: fakePrograms('booster') });

test('at session start in a session host the auto setting tells the agent the rule; /meter off and other places hear nothing', async () => {
	const env = boosterEnv();
	const base = handlerContext(['meter']);
	const withAuto = { ...base, env, settings: { ...base.settings, settings: { meter: { auto: true } } } };
	const start = (context: typeof base, sessionId = 's1') =>
		meterModule.handlers['session.start']({ harness: 'claude', cwd: '/repo', name: 'session.start', source: 'startup', sessionId }, context);
	assert.match((await start(withAuto))?.context ?? '', /^Auto mode \(kalfa meter\): close a Section[\s\S]*from 100k[\s\S]*--switch/);
	assert.equal(await start({ ...base, env }), undefined, 'the setting is off');
	assert.equal(await start({ ...withAuto, env: { ...env, PATH: '' } }), undefined, 'no booster on PATH: no host');
	const herdr = { ...env, BOOSTER_SESSION_ID: '', HERDR_ENV: '1', HERDR_PANE_ID: 'w1:p1', PATH: fakePrograms('herdr') };
	assert.match((await start({ ...withAuto, env: herdr }))?.context ?? '', /^Auto mode/, 'Herdr is a host too');
	writeState(stateDir(env), 's2', { level: 0, auto: false });
	assert.equal(await start(withAuto, 's2'), undefined, '/meter on or off ended it');
});

/** A transcript with one request of `context` tokens. */
function transcript(context: number): string {
	const path = join(tempDir(), 's.jsonl');
	const request = { type: 'assistant', requestId: 'r1', timestamp: new Date().toISOString(), message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: context - 10, output_tokens: 1 } } };
	writeFileSync(path, `${JSON.stringify(request)}\n`);
	return path;
}

test('a Section close starts a Reset only with --switch, from RESET_FROM, in Auto mode with a host; it goes on unless --wait; a plain close is a keep', () => {
	const env = boosterEnv();
	const context = { ...handlerContext(['meter']), env, usage: claudeAdapter.usage };
	const jobs: ResetJob[] = [];
	const deps: ResetDeps = { spawn: (job) => jobs.push(job), now: () => NOW };
	const event = (path: string, extra = {}): CoreEvent => ({ harness: 'claude', cwd: '/repo', name: 'section.close', task: 't', record: '/r', section: { title: 's', parts: new Map() }, sessionId: 's1', transcript: path, ...extra });
	const dir = stateDir(env);
	const big = transcript(RESET_FROM + 10_000);

	assert.equal(sectionClose(event(big, { switch: true }), context, deps), undefined, 'not in Auto mode');
	writeState(dir, 's1', { level: 0, auto: true });
	assert.match(sectionClose(event(big, { switch: true }), { ...context, env: { ...env, PATH: '' } }, deps)?.context ?? '', /no session host[\s\S]*Do not ask the Operator to compact/);
	assert.equal(sectionClose(event(transcript(RESET_FROM - 1), { switch: true }), context, deps), undefined, 'below RESET_FROM');

	assert.equal(sectionClose(event(big), context, deps), undefined, 'a plain close: no Reset, no text');
	assert.deepEqual(readResets(dir).map((e) => [e.kind, e.from]), [['keep', 's1']]);

	const told = sectionClose(event(big, { switch: true }), context, deps)?.context ?? '';
	assert.match(told, /then the host types "continue"[\s\S]*Next part must name the next work[\s\S]*end your turn; start no new work/);
	assert.deepEqual(jobs, [{ host: 'booster', id: 'b1', session: 's1', repo: '/repo', task: 't', model: 'claude-opus-5-5', context: RESET_FROM + 10_000, trigger: 'switch', goOn: true }]);
	assert.match(sectionClose(event(big, { switch: true }), context, deps)?.context ?? '', /already waits/);
	assert.equal(jobs.length, 1, 'one waiter per session');

	// The Next waits for the Operator: the session waits after the /clear.
	const waits = { ...context, env: boosterEnv('b2') };
	writeState(stateDir(waits.env), 's1', { level: 0, auto: true });
	const waitTold = sectionClose(event(big, { switch: true, wait: true }), waits, deps)?.context ?? '';
	assert.match(waitTold, /resets \(\/clear\) when your turn ends and waits[\s\S]*next prompt loads[\s\S]*Next part/);
	assert.doesNotMatch(waitTold, /end your turn/, 'the turn is never cut short');
	assert.deepEqual([jobs[1]?.goOn, jobs[1]?.trigger], [false, 'switch']);
});

test('a Task close in Auto mode resets after the Cleanup and goes on, or with --wait waits for the Operator', () => {
	const context = (env: NodeJS.ProcessEnv) => ({ ...handlerContext(['meter']), env, usage: claudeAdapter.usage, settings: { ...handlerContext(['meter']).settings, settings: { meter: { auto: true } } } });
	const jobs: ResetJob[] = [];
	const deps = { spawn: (job: ResetJob) => jobs.push(job), now: () => NOW };
	const event = (path: string, wait?: true): CoreEvent => ({ harness: 'claude', cwd: '/repo', name: 'task.close', task: 't', record: '/r', sessionId: 's1', transcript: path, ...(wait && { wait }) });
	assert.match(taskClose(event(transcript(RESET_FROM)), context(boosterEnv('b1')), deps)?.context ?? '', /after the Cleanup[\s\S]*resets[\s\S]*types "continue"[\s\S]*the next Task of the Plan/);
	assert.match(taskClose(event(transcript(RESET_FROM), true), context(boosterEnv('b2')), deps)?.context ?? '', /after the Cleanup[\s\S]*resets \(\/clear\) and waits/);
	assert.deepEqual(jobs.map((job) => [job.trigger, job.goOn]), [['task', true], ['task', false]]);
	assert.equal(taskClose(event(transcript(RESET_FROM - 1)), context(boosterEnv('b9')), deps), undefined, 'small: nothing');
});

/** A fake host: the agent's session id changes when /clear is typed, and then `started` runs (the new session's start). */
function fakeHost(sessions: string[], started: () => void = () => {}) {
	const calls: string[] = [];
	let current = 0;
	const driver: HostDriver = {
		waitTurnEnd: () => void calls.push('wait'),
		agentSession: () => (calls.push('session'), sessions[current]),
		prompt: (_, text) => {
			calls.push(`prompt ${text}`);
			if (text !== '/clear') return;
			current = Math.min(current + 1, sessions.length - 1);
			started();
		},
	};
	return { driver, calls };
}

test('the waiter waits for the turn, leaves the Handoff mark, clears, proves the new session id, carries Auto mode, and types the continue word only when the point goes on, after the new session took the mark', () => {
	const dir = tempDir();
	const job: ResetJob = { host: 'booster', id: 'b1', session: 'old', repo: '/repo', task: 't', model: 'claude-opus-5-5', context: 160_000, trigger: 'switch', goOn: false };
	writeState(dir, 'old', { level: 2, auto: true, compactAt: 150_000 });
	claimPending(dir, job.host, job.id, NOW);
	const host = fakeHost(['old', 'new']);
	let now = NOW;
	const entry = runReset(job, { driver: host.driver, dir, now: () => now, sleep: (ms) => (now += ms) });
	assert.equal(entry.kind, 'reset');
	assert.equal(entry.to, 'new');
	assert.deepEqual(host.calls, ['wait', 'session', 'prompt /clear', 'session'], 'nothing typed after /clear: the session waits for the Operator');
	assert.deepEqual(readState(dir, 'new'), { auto: true, compactAt: 150_000, level: 0 });
	assert.deepEqual(readResets(dir).map((e) => [e.kind, e.trigger, e.goOn]), [['reset', 'switch', false]]);
	assert.ok(claimPending(dir, job.host, job.id, NOW), 'the claim is released');
	assert.deepEqual(takeHandoff(dir, 'booster', 'b1', Date.now()), { task: 't', repo: '/repo' });
	assert.equal(takeHandoff(dir, 'booster', 'b1', Date.now()), undefined, 'taken once');

	// Going on: the continue word that names the Task, only once the new session's start took the marker.
	let mark: ReturnType<typeof takeHandoff>;
	const onward = fakeHost(['old', 'next'], () => (mark = takeHandoff(dir, 'booster', 'b1', Date.now())));
	assert.equal(runReset({ ...job, goOn: true }, { driver: onward.driver, dir, now: () => now, sleep: (ms) => (now += ms) }).kind, 'reset');
	assert.deepEqual(mark!, { task: 't', repo: '/repo', goOn: true });
	assert.equal(onward.calls.at(-1), 'prompt continue: Task t (repo)');
	const untaken = fakeHost(['old', 'next']);
	const late = runReset({ ...job, goOn: true }, { driver: untaken.driver, dir, now: () => now, sleep: (ms) => (now += ms) });
	assert.match(late.reason ?? '', /did not take the Handoff marker; nothing typed/);
	assert.equal(late.to, 'next');
	assert.equal(untaken.calls.filter((c) => c.startsWith('prompt')).length, 1, 'only /clear was typed');
	assert.equal(takeHandoff(dir, 'booster', 'b1', Date.now()), undefined, 'no marker left behind');

	const stuck = runReset(job, { driver: fakeHost(['old']).driver, dir, now: () => now, sleep: (ms) => (now += ms) });
	assert.match(stuck.reason ?? '', /no new session id/);
	assert.equal(takeHandoff(dir, 'booster', 'b1', Date.now()), undefined, 'no mark left when /clear failed');
	const moved = fakeHost(['other']);
	assert.match(runReset(job, { driver: moved.driver, dir, now: () => now, sleep: () => {} }).reason ?? '', /another conversation/);
	assert.ok(!moved.calls.some((c) => c.startsWith('prompt')), 'nothing typed into another conversation');
});

test('after a Reset the new session start asks for a wake and shows what it waits for, and the first prompt that is no continue word brings the Handoff', async () => {
	const env = boosterEnv();
	const dir = stateDir(env);
	const repo = gitRepo({ '.gitignore': '.kalfa/\n' });
	writeRecord(repo, { id: 't', header: { schema: 1, goal: 'the goal', status: 'open', started: '2026-12-04' }, sections: [{ title: 'one', parts: new Map([['Next', 'Ask the Operator: push, PR and merge?']]) }] });
	const job: ResetJob = { host: 'booster', id: 'b1', session: 'old', repo, task: 't', model: 'm', context: 160_000, trigger: 'task', goOn: false };
	runReset(job, { driver: fakeHost(['old', 'new']).driver, dir, now: () => NOW, sleep: () => {} });
	const context = { ...handlerContext(['meter']), env };
	const started = await meterModule.handlers['session.start']({ harness: 'claude', cwd: repo, name: 'session.start', source: 'clear', sessionId: 'new' }, context);
	assert.deepEqual(started?.wake, { event: 'prompt.submit', data: { task: 't', repo } });
	assert.equal(started?.notice, "kalfa: Auto mode reset this session after Task t. It waits for you:\nAsk the Operator: push, PR and merge?\nYour answer brings the Task's Handoff.");
	const prompt = (text: string) => meterModule.handlers['prompt.submit']({ harness: 'claude', cwd: repo, name: 'prompt.submit', prompt: text, sessionId: 'new' }, { ...context, wake: started!.wake!.data });
	assert.match((await prompt('yes for 1'))?.context ?? '', /Auto mode reset this session at a logical point of Task t \(open\)[\s\S]*push, PR and merge/);
	assert.equal(await prompt('continue'), undefined, 'a continue word: the Core brings the Handoff');
	assert.equal(await prompt('continue: Task t (repo)'), undefined, 'the long form too');

	// A Reset that goes on says so; its own continue word follows.
	writeFileSync(join(dir, 'reset-booster-b1.handoff'), JSON.stringify({ task: 't', repo, goOn: true }));
	const goes = await meterModule.handlers['session.start']({ harness: 'claude', cwd: repo, name: 'session.start', source: 'clear', sessionId: 'new' }, context);
	assert.equal(goes?.notice, 'kalfa: Auto mode reset this session after Task t; it goes on by itself.');
});

test('the Resets part measures the net from the cost per request before and after, beside the estimate, and a keep against what followed', () => {
	const request = (at: number, context: number, write = 0) => ({ id: `r${at}`, at, model: 'claude-opus-5-5', usage: { ...usage, cacheWrite: { '5m': 0, '1h': write }, cacheRead: context - write }, context, trigger: 'operator' as const, tools: [] });
	const sessions: SessionUsage[] = [
		{ project: 'p', id: 'new', requests: [request(NOW + 1, 70_000, 70_000), ...Array.from({ length: 39 }, (_, i) => request(NOW + 2 + i, 75_000))] },
		{ project: 'p', id: 'old', requests: Array.from({ length: 25 }, (_, i) => request(NOW - 25 + i, 160_000)) },
		{ project: 'p', id: 'kept', requests: [request(NOW - 1, 170_000), request(NOW + 5, 171_000), request(NOW + 6, 172_000)] },
	];
	const base = { repo: '/repo', task: 't', model: 'claude-opus-5-5', context: 160_000, payback: 28 };
	const lines = resets(
		[
			{ ...base, at: NOW, kind: 'reset', from: 'old', to: 'new' },
			{ ...base, at: NOW, kind: 'skip', from: 'kept', estimate: 4 },
			{ ...base, at: NOW + 5, kind: 'keep', from: 'kept' },
			{ ...base, at: NOW, kind: 'failed', from: 'x', reason: '/clear showed no new session id' },
		],
		sessions,
	);
	assert.equal(lines[0], 'Resets (Auto mode): 1 done, 2 kept, 1 failed.');
	// Before: 160k read at $0.20/M = $0.032 a request. After: $0.56 written once, then 75k read = $0.015;
	// the average of 40 is $0.0287, so the net is $1.28 - $1.145 = $0.135. The estimate: 90k less read x 40 - $0.56 = $0.16.
	assert.match(lines[1]!, /160k→70k {2}40 requests after {2}per request \$0\.03 → \$0\.03 {2}measured net \$0\.14 {2}estimate net \$0\.16/);
	// The session's next close at NOW + 5 ends the first keep's count.
	assert.match(lines[2]!, /kept: 4 requests expected, 1 followed/);
	assert.match(lines[3]!, /kept: 1 followed/);
	assert.match(lines[4]!, /failed: \/clear showed no new session id/);
	assert.equal(lines[5], '  measured net of 1 Resets: $0.14');
	assert.deepEqual(resets([], sessions), []);
});
