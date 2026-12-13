// Auto mode: the setting and the /meter switch, the note at a large context,
// the session start line, the logical points that start a Reset (a Section
// close with --switch, a Task close; each goes on by itself), the first prompt after it,
// the waiter's steps against a fake host, a /clear that the session cannot
// take or that the conversation overtook, and the Resets part of the usage
// report.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../../src/adapters/claude/adapter.ts';
import type { CoreEvent } from '../../src/core/events.ts';
import { thisMachine } from '../../src/core/machine-name.ts';
import type { LastRequest, SessionUsage } from '../../src/core/usage.ts';
import { handlerContext } from '../../test/fakes.ts';
import { gitRepo, tempDir } from '../../test/helpers.ts';
import { COMPACT_AT, LARGE_AT, LARGE_EVERY, RESET_FROM } from './budget.ts';
import { decide, type GuardInput } from './guard.ts';
import { writeRecord } from '../../src/core/task-record.ts';
import { meterModule, type ResetDeps, sectionClose, taskClose } from './handlers.ts';
import { claimReset, holdsClaim } from './claim.ts';
import { boosterDriver, type HostDriver } from './host.ts';
import { resets } from './report.ts';
import { READY_WAIT_MS, readResets, type ResetJob, resetJobSchema, runReset, takeHandoff } from './reset.ts';
import { readState, stateDir, writeState } from './state.ts';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const usage = { input: 0, output: 0, cacheWrite: { '5m': 0, '1h': 0 }, cacheRead: 0 };
const last = (context: number): LastRequest => ({ id: 'r', at: NOW - 60_000, model: 'claude-opus-5-5', usage, context, trigger: 'tool-result', tools: [], ttl: '1h' });
const input = (over: Partial<GuardInput>): GuardInput => ({ event: 'prompt', prompt: 'x', last: last(120_000), now: NOW, state: { level: 0 }, compactAt: COMPACT_AT, fresh: () => '', withOperator: () => false, ...over });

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

test('a Section close starts a Reset only with --switch, from RESET_FROM, in Auto mode with a host; it goes on by itself; a plain close is a keep', () => {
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
	assert.match(told, /then the host types "continue"[\s\S]*Next part must name the next work, or the question or yes the Operator must give[\s\S]*asks that at once[\s\S]*end your turn; start no new work/);
	const { claim, ...job } = jobs[0]!;
	assert.deepEqual(job, { host: 'booster', id: 'b1', machine: thisMachine(env), session: 's1', repo: '/repo', task: 't', model: 'claude-opus-5-5', context: RESET_FROM + 10_000, trigger: 'switch' });
	assert.ok(holdsClaim(dir, job, claim), 'the waiter gets the claim it must hold');
	assert.deepEqual(resetJobSchema.parse(JSON.parse(JSON.stringify(jobs[0]))), jobs[0], 'the job passes to the waiter whole');
	assert.match(sectionClose(event(big, { switch: true }), context, deps)?.context ?? '', /already waits/);
	assert.equal(jobs.length, 1, 'one waiter per session');
});

test('a Task close in Auto mode resets after the Cleanup and goes on by itself', () => {
	const context = (env: NodeJS.ProcessEnv) => ({ ...handlerContext(['meter']), env, usage: claudeAdapter.usage, settings: { ...handlerContext(['meter']).settings, settings: { meter: { auto: true } } } });
	const jobs: ResetJob[] = [];
	const deps = { spawn: (job: ResetJob) => jobs.push(job), now: () => NOW };
	const event = (path: string): CoreEvent => ({ harness: 'claude', cwd: '/repo', name: 'task.close', task: 't', record: '/r', sessionId: 's1', transcript: path });
	assert.match(taskClose(event(transcript(RESET_FROM)), context(boosterEnv('b1')), deps)?.context ?? '', /after the Cleanup[\s\S]*resets[\s\S]*types "continue"[\s\S]*the next Task of the Plan[\s\S]*asks that at once/);
	assert.deepEqual(jobs.map((job) => job.trigger), ['task']);
	assert.equal(taskClose(event(transcript(RESET_FROM - 1)), context(boosterEnv('b9')), deps), undefined, 'small: nothing');
	for (const role of ['worker', 'orchestrator']) {
		assert.equal(taskClose(event(transcript(RESET_FROM)), context({ ...boosterEnv('b2'), KALFA_AGENT_ROLE: role }), deps), undefined, `the Task of a session with the role ${role} is its whole work: no next work to go on with`);
	}
	assert.equal(jobs.length, 1);
});

interface FakeHost {
	/** Runs when /clear is typed: the new session's start. */
	started?: () => void;
	/** Why the session cannot take a prompt at this try; undefined types it. */
	refuse?: () => string | undefined;
	/** Since when the host shows the agent idle. */
	idleSince?: () => number | undefined;
}

/** A fake host: the agent's session id changes when /clear is typed. */
function fakeHost(sessions: string[], { started = () => {}, refuse = () => undefined, idleSince = () => undefined }: FakeHost = {}) {
	const calls: string[] = [];
	let current = 0;
	const driver: HostDriver = {
		waitTurnEnd: () => void calls.push('wait'),
		view: () => (calls.push('view'), { agent: sessions[current], idleSince: idleSince() }),
		prompt: (_, text) => void calls.push(`prompt ${text}`),
		promptIfReady: (_, text) => {
			const refused = refuse();
			calls.push(refused ? `refused ${refused}` : `now ${text}`);
			if (refused) return refused;
			current = Math.min(current + 1, sessions.length - 1);
			started();
			return undefined;
		},
	};
	return { driver, calls, typed: () => calls.filter((c) => c.startsWith('now') || c.startsWith('prompt')) };
}

const B1 = { host: 'booster', id: 'b1' } as const;

/** The job of a waiter that holds its claim, as a logical point leaves it. */
function claimedJob(dir: string, over: Partial<ResetJob> = {}): ResetJob {
	const job = { ...B1, session: 'old', repo: '/repo', task: 't', model: 'claude-opus-5-5', context: 160_000, trigger: 'switch' as const, ...over };
	const claim = claimReset(dir, job, job.session, NOW);
	assert.ok(claim, 'no earlier claim is in the way');
	return { ...job, claim };
}

/** A clock that only a sleep moves; `during` runs in each sleep, with the time since the start. */
function fakeClock(during: (elapsed: number) => void = () => {}) {
	let now = NOW;
	const sleeps: number[] = [];
	return {
		sleeps,
		now: () => now,
		sleep: (ms: number) => {
			sleeps.push(ms);
			now += ms;
			during(now - NOW);
		},
	};
}

/** The marker and the claim that a Reset may leave in its folder. */
const leftOvers = (dir: string) => readdirSync(dir).filter((name) => /\.(handoff|pending)$/.test(name));

test('the waiter waits for the turn, leaves the Handoff mark, clears at the first try, proves the new session id, carries Auto mode, and types the continue word after the new session took the mark', () => {
	const dir = tempDir();
	writeState(dir, 'old', { level: 2, auto: true, compactAt: 150_000 });
	let mark: ReturnType<typeof takeHandoff>;
	const started = () => void (mark = takeHandoff(dir, 'booster', 'b1', Date.now()));
	const host = fakeHost(['old', 'new'], { started });
	const entry = runReset(claimedJob(dir), { driver: host.driver, dir, ...fakeClock() });
	assert.equal(entry.kind, 'reset');
	assert.equal(entry.to, 'new');
	assert.deepEqual(host.calls, ['wait', 'view', 'now /clear', 'view', 'prompt continue: Task t (repo)'], 'the continue word that names the Task, once the new session took the mark');
	assert.deepEqual(mark!, { task: 't', repo: '/repo', trigger: 'switch' });
	assert.deepEqual(readState(dir, 'new'), { auto: true, compactAt: 150_000, level: 0 });
	assert.deepEqual(readResets(dir).map((e) => [e.kind, e.trigger, e.to]), [['reset', 'switch', 'new']]);
	assert.deepEqual(leftOvers(dir), [], 'taken once, and the claim is released');

	const untaken = fakeHost(['old', 'next']);
	const late = runReset(claimedJob(dir), { driver: untaken.driver, dir, ...fakeClock() });
	assert.match(late.reason ?? '', /did not take the Handoff marker; nothing typed/);
	assert.equal(late.to, 'next');
	assert.deepEqual(untaken.typed(), ['now /clear'], 'only /clear was typed');
	assert.deepEqual(leftOvers(dir), []);

	const stuck = runReset(claimedJob(dir), { driver: fakeHost(['old']).driver, dir, ...fakeClock() });
	assert.match(stuck.reason ?? '', /no new session id/);
	assert.deepEqual(leftOvers(dir), [], 'no mark left when /clear failed');

	const broken = fakeHost(['old'], { refuse: () => assert.fail('the host is gone') });
	assert.equal(runReset(claimedJob(dir), { driver: broken.driver, dir, ...fakeClock() }).kind, 'failed');
	assert.deepEqual(leftOvers(dir), [], 'none when the host fails during the try');
});

test('a /clear that meets unsent text types nothing and leaves nothing, and the Reset goes on once the text is gone', () => {
	const dir = tempDir();
	const mark = join(dir, 'reset-booster-b1.handoff');
	const gone = 10 * 60_000;
	const clock = fakeClock(() => assert.deepEqual(leftOvers(dir), ['reset-booster-b1.pending'], 'between two tries only the claim stands'));
	const refuse = () => {
		const at = clock.now() - NOW;
		assert.ok(existsSync(mark), 'the mark is there when /clear is typed');
		if (at >= gone) return undefined;
		// As old as the wait between the first try and the last: a later try must write it again.
		utimesSync(mark, new Date(Date.now() - gone), new Date(Date.now() - gone));
		return at < 3000 ? 'quiet' : 'draft';
	};
	let taken: ReturnType<typeof takeHandoff>;
	// The turn's end settles a moment after the host told it, and the idle time stays from there.
	const host = fakeHost(['old', 'new'], { refuse, started: () => void (taken = takeHandoff(dir, 'booster', 'b1', Date.now())), idleSince: () => NOW + 300 });
	const entry = runReset(claimedJob(dir), { driver: host.driver, dir, now: clock.now, sleep: clock.sleep });
	assert.equal(entry.kind, 'reset');
	assert.deepEqual(taken!, { task: 't', repo: '/repo', trigger: 'switch' }, 'the mark of the last try is fresh');
	assert.deepEqual(host.typed(), ['now /clear', 'prompt continue: Task t (repo)']);
	assert.deepEqual(clock.sleeps.slice(0, 6), [1000, 2000, 4000, 8000, 15_000, 15_000], 'soon after a turn, then seldom');
	assert.deepEqual(leftOvers(dir), []);
});

/** The meter's hooks in the host session b1, for the conversation `old` at 160k tokens. */
function meterHooks() {
	const env = boosterEnv('b1');
	const context = { ...handlerContext(['meter']), env, usage: claudeAdapter.usage };
	const common = { harness: 'claude', cwd: '/repo', transcript: transcript(160_000) };
	return {
		dir: stateDir(env),
		prompt: (prompt: string, sessionId = 'old') => void meterModule.handlers['prompt.submit']({ ...common, name: 'prompt.submit', prompt, sessionId }, context),
		start: (source: 'compact' | 'resume', sessionId = 'old') => void meterModule.handlers['session.start']({ ...common, name: 'session.start', source, sessionId }, context),
	};
}

test('once the Operator sent a prompt the Reset is dropped: nothing typed, nothing left, no fault, and the next point resets at once', () => {
	const { dir, prompt } = meterHooks();
	let next: ResetJob | undefined;
	const clock = fakeClock((elapsed) => {
		if (next || elapsed < 60_000) return;
		prompt('and also look at the other file');
		next = claimedJob(dir, { task: 'next' });
	});
	const host = fakeHost(['old', 'new'], { refuse: () => 'draft' });
	const entry = runReset(claimedJob(dir), { driver: host.driver, dir, now: clock.now, sleep: clock.sleep });
	assert.equal(entry.kind, 'dropped');
	assert.match(entry.reason ?? '', /went on with a new turn or a compaction; nothing typed/);
	assert.deepEqual(host.typed(), []);
	assert.ok(next, 'the next logical point claims the session while the old waiter still sleeps');
	assert.ok(holdsClaim(dir, B1, next.claim), 'the old waiter leaves the claim of the next one');
	assert.deepEqual(leftOvers(dir), ['reset-booster-b1.pending']);
	assert.equal(clock.sleeps.at(-1), 15_000, 'dropped at the first look after the prompt');
	const lines = resets(readResets(dir), []);
	assert.equal(lines[0], 'Resets (Auto mode): 0 done, 0 kept, 1 dropped, 0 failed.');
	assert.match(lines[1]!, /dropped: the conversation went on/);
});

test('a turn that began while the first one still ran drops the Reset before the host is asked, also when that turn outlasts the wait', () => {
	for (const waitTurnEnd of [() => {}, () => assert.fail('timed out')]) {
		const { dir, prompt } = meterHooks();
		const job = claimedJob(dir);
		const host = fakeHost(['old', 'new']);
		const entry = runReset(job, { driver: { ...host.driver, waitTurnEnd: () => (prompt('wait, one more thing'), waitTurnEnd()) }, dir, ...fakeClock() });
		assert.equal(entry.kind, 'dropped');
		assert.deepEqual(host.calls, [], 'a host that cannot refuse types nothing either');
		assert.deepEqual(leftOvers(dir), []);
	}
});

test('what ends the claim: a prompt that begins a turn in its conversation, or a compaction; not a background task, an answered /meter or another conversation', () => {
	const { dir, prompt, start } = meterHooks();
	const ends = (act: () => void) => {
		const { claim } = claimedJob(dir);
		act();
		const ended = !holdsClaim(dir, B1, claim);
		for (const name of leftOvers(dir)) prompt('yes', 'old');
		return ended;
	};
	assert.ok(ends(() => prompt('go on')));
	assert.ok(ends(() => prompt('kalfa worker result: Task x closed (Done when: met).')), "another session's prompt: its turn is not in the Handoff");
	assert.ok(ends(() => start('compact')));
	assert.ok(!ends(() => prompt('<task-notification>\n<event>build done</event>\n</task-notification>')), 'the Reset waits for background work');
	assert.ok(!ends(() => prompt('/meter 300k')), 'the hook answers it; no turn begins');
	assert.ok(!ends(() => prompt('go on', 'nested')), 'an agent that runs inside the session');
	assert.ok(!ends(() => start('resume')), 'the same conversation, after a restart of the host');
});

test('the host shows a turn whose hook did not run, and another conversation; both drop the Reset', () => {
	const dir = tempDir();
	let idleSince = NOW;
	const clock = fakeClock((elapsed) => {
		if (elapsed > 60_000) idleSince = NOW + 50_000;
	});
	const host = fakeHost(['old', 'new'], { refuse: () => (idleSince === NOW ? 'draft' : undefined), idleSince: () => idleSince });
	const entry = runReset(claimedJob(dir), { driver: host.driver, dir, now: clock.now, sleep: clock.sleep });
	assert.equal(entry.kind, 'dropped');
	assert.match(entry.reason ?? '', /worked again after its turn ended; nothing typed/);
	assert.deepEqual(host.typed(), []);

	const moved = fakeHost(['other']);
	const other = runReset(claimedJob(dir), { driver: moved.driver, dir, ...fakeClock() });
	assert.equal(other.kind, 'dropped');
	assert.match(other.reason ?? '', /another conversation/);
	assert.deepEqual(moved.typed(), [], 'nothing typed into another conversation');
	assert.deepEqual(leftOvers(dir), []);
});

test('a session that never takes /clear fails at the limit, after few tries, and blocks no later Reset', () => {
	const dir = tempDir();
	const clock = fakeClock();
	const host = fakeHost(['old', 'new'], { refuse: () => 'draft' });
	const entry = runReset(claimedJob(dir), { driver: host.driver, dir, now: clock.now, sleep: clock.sleep });
	assert.equal(entry.kind, 'failed');
	assert.match(entry.reason ?? '', /could not take \/clear for 30 min after its turn \(draft\); nothing typed/);
	assert.ok(clock.now() - NOW >= READY_WAIT_MS && clock.now() - NOW < READY_WAIT_MS + 60_000);
	assert.ok(host.calls.length < 260, `two programs a try: ${host.calls.length}`);
	assert.deepEqual(host.typed(), []);
	assert.deepEqual(leftOvers(dir), []);
	assert.ok(claimedJob(dir), 'the next point claims the session');
});

test('with a booster that does not know -if-ready the Reset works as before', () => {
	const dir = tempDir();
	const calls: string[] = [];
	let agent = 'old';
	const driver = boosterDriver((args) => {
		calls.push(args.join(' '));
		if (args.includes('-if-ready')) throw Object.assign(new Error('Command failed'), { status: 2, stderr: 'flag provided but not defined: -if-ready\nUsage of prompt:\n' });
		if (args.at(-1) === '/clear') {
			agent = 'new';
			takeHandoff(dir, 'booster', 'b1', Date.now());
		}
		return args[0] === 'list' ? JSON.stringify([{ id: 'b1', agent, status: { state: 'idle', since: new Date(NOW).toISOString() } }]) : '';
	});
	assert.equal(runReset(claimedJob(dir), { driver, dir, ...fakeClock() }).kind, 'reset');
	assert.deepEqual(calls, ['wait -timeout 7200s b1', 'list -json', 'prompt -if-ready b1 /clear', 'prompt b1 /clear', 'list -json', 'prompt b1 continue: Task t (repo)']);
});

test('after a Reset the new session start asks for a wake and names the point, and a first prompt that is no continue word brings the Handoff', async () => {
	const env = boosterEnv();
	const dir = stateDir(env);
	const repo = gitRepo({ '.gitignore': '.kalfa/\n' });
	writeRecord(repo, { id: 't', header: { schema: 1, goal: 'the goal', status: 'open', started: '2026-12-04' }, sections: [{ title: 'one', parts: new Map([['Next', 'Ask the Operator: push, PR and merge?']]) }] });
	// The new session's start runs inside the /clear, as in booster: the waiter then types its continue word.
	const context = { ...handlerContext(['meter']), env };
	const start = () => meterModule.handlers['session.start']({ harness: 'claude', cwd: repo, name: 'session.start', source: 'clear', sessionId: 'new' }, context);
	let started: Awaited<ReturnType<typeof start>>;
	let pending: Promise<void> | undefined;
	const host = fakeHost(['old', 'new'], { started: () => void (pending = Promise.resolve(start()).then((result) => void (started = result))) });
	assert.equal(runReset(claimedJob(dir, { repo, trigger: 'task' }), { driver: host.driver, dir, ...fakeClock() }).kind, 'reset');
	assert.match(host.calls.at(-1) ?? '', /^prompt continue: Task t \(/);
	await pending;
	assert.deepEqual(started?.wake, { event: 'prompt.submit', data: { task: 't', repo } });
	assert.equal(started?.notice, 'kalfa: Auto mode reset this session after Task t closed; it goes on by itself.');
	const prompt = (text: string) => meterModule.handlers['prompt.submit']({ harness: 'claude', cwd: repo, name: 'prompt.submit', prompt: text, sessionId: 'new' }, { ...context, wake: started!.wake!.data });
	assert.match((await prompt('yes for 1'))?.context ?? '', /Auto mode reset this session at a logical point of Task t \(open\)[\s\S]*push, PR and merge/);
	assert.equal(await prompt('continue'), undefined, 'a continue word: the Core brings the Handoff');
	assert.equal(await prompt('continue: Task t (repo)'), undefined, 'the long form too');

	// A Section switch is named as one, not as a Task close.
	writeFileSync(join(dir, 'reset-booster-b1.handoff'), JSON.stringify({ task: 't', repo, trigger: 'switch' }));
	assert.equal((await start())?.notice, 'kalfa: Auto mode reset this session at a Section close of Task t (the work moved on); it goes on by itself.');
	writeFileSync(join(dir, 'reset-booster-b1.handoff'), JSON.stringify({ task: '', repo, trigger: 'command' }));
	assert.equal((await start())?.notice, 'kalfa: Auto mode reset this session at a break; it goes on by itself.');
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
			{ ...base, at: NOW, kind: 'dropped', from: 'y', reason: 'the conversation went on' },
		],
		sessions,
	);
	assert.equal(lines[0], 'Resets (Auto mode): 1 done, 2 kept, 1 dropped, 1 failed.');
	// Before: 160k read at $0.20/M = $0.032 a request. After: $0.56 written once, then 75k read = $0.015;
	// the average of 40 is $0.0287, so the net is $1.28 - $1.145 = $0.135. The estimate: 90k less read x 40 - $0.56 = $0.16.
	assert.match(lines[1]!, /160k→70k {2}40 requests after {2}per request \$0\.03 → \$0\.03 {2}measured net \$0\.14 {2}estimate net \$0\.16/);
	// The session's next close at NOW + 5 ends the first keep's count.
	assert.match(lines[2]!, /kept: 4 requests expected, 1 followed/);
	assert.match(lines[3]!, /kept: 1 followed/);
	assert.match(lines[4]!, /failed: \/clear showed no new session id/);
	assert.match(lines[5]!, /dropped: the conversation went on/);
	assert.equal(lines[6], '  measured net of 1 Resets: $0.14');
	assert.deepEqual(resets([], sessions), []);
});
