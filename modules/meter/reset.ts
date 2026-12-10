// Auto mode's Reset: at a logical point (a Section close the agent marks as a
// work switch, a Task close, `kalfa meter reset`), a /clear typed into the
// session by its host (host.ts: booster or Herdr) without the Operator, once
// the agent's turn has ended by itself; the Reset never cuts a turn short.
// The point starts a detached waiter (`kalfa meter reset-wait`), because the
// session cannot clear itself while its turn runs: the waiter waits for the
// turn to end, leaves the Handoff marker for the new session, types /clear,
// waits for a new agent session id (the proof that it cleared) and carries
// the meter state to it. When the work goes on by itself (the default since
// 2026-12-10: the Operator found the cleared, waiting sessions a stop), it
// waits until the new session's start has taken the marker, so the session's
// wakes are written, and types the continue word that names the Task; the
// Core loads the Handoff from the session's line of work. A point marked
// --wait types nothing: the new session's notice shows the Next, and the
// Operator's answer brings the Handoff (handlers.ts). Each Reset, keep and
// failure goes to resets.jsonl with the facts known then; the usage report
// measures its cost and saving from the transcripts later.
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { continuePrompt } from '../../src/core/continue-word.ts';
import { hostTag } from '../../src/core/host-session.ts';
import { errorText } from '../herdr/launcher.ts';
import { type HostDriver, type HostName } from './host.ts';
import { readState, writeState } from './state.ts';

/** How long the waiter waits for the turn to end; a pending claim older than this is stale. */
export const TURN_WAIT_MS = 2 * 60 * 60 * 1000;
/** How long /clear may take to show a new session id. */
export const CLEAR_WAIT_MS = 60_000;
const POLL_MS = 500;

/** What `section close` hands the waiter. */
/** What started a Reset: a Section close with --switch, a Task close, or `kalfa meter reset`. */
export const RESET_TRIGGERS = ['switch', 'task', 'command'] as const;

export const resetJobSchema = z.strictObject({
	host: z.enum(['booster', 'herdr']),
	/** The host's id of the session: a booster session id or a Herdr pane. */
	id: z.string().min(1),
	session: z.string().min(1),
	repo: z.string(),
	task: z.string(),
	model: z.string(),
	context: z.number(),
	trigger: z.enum(RESET_TRIGGERS),
	/** The session goes on by itself: the continue word follows the /clear; otherwise it waits for the Operator. */
	goOn: z.boolean(),
});

export type ResetJob = z.infer<typeof resetJobSchema>;

const entrySchema = z.object({
	at: z.number(),
	/** `skip`: an older form of `keep` that came with the agent's estimate of the requests left. */
	kind: z.enum(['reset', 'keep', 'skip', 'failed']),
	repo: z.string(),
	task: z.string(),
	model: z.string(),
	/** The context of the session's last request before the Reset. */
	context: z.number(),
	/** The session before the Reset; the new one in `to`. */
	from: z.string(),
	to: z.string().optional(),
	/** The payback estimate the agent was given, in requests (older entries). */
	payback: z.number().optional(),
	/** A skip: the agent's estimate of the requests left. */
	estimate: z.number().optional(),
	reason: z.string().optional(),
	/** What started it (entries from 2026-12-04 on); a keep: a Section close without --switch. */
	trigger: z.enum(RESET_TRIGGERS).optional(),
	/** The session went on by itself ("continue"), not waiting for the Operator. */
	goOn: z.boolean().optional(),
});

/** One line of resets.jsonl. */
export type ResetEntry = z.infer<typeof entrySchema>;

export const resetLogPath = (dir: string) => join(dir, 'resets.jsonl');

export function logReset(dir: string, entry: ResetEntry): void {
	mkdirSync(dir, { recursive: true });
	appendFileSync(resetLogPath(dir), `${JSON.stringify(entry)}\n`);
}

/** Every entry of the log; a broken line is left out. */
export function readResets(dir: string): ResetEntry[] {
	let text: string;
	try {
		text = readFileSync(resetLogPath(dir), 'utf8');
	} catch {
		return [];
	}
	return text.split('\n').flatMap((line) => {
		try {
			const parsed = entrySchema.safeParse(JSON.parse(line));
			return parsed.success ? [parsed.data] : [];
		} catch {
			return [];
		}
	});
}

const tag = (host: HostName, id: string) => hostTag({ host, id });
const pendingPath = (dir: string, host: HostName, id: string) => join(dir, `reset-${tag(host, id)}.pending`);
const handoffPath = (dir: string, host: HostName, id: string) => join(dir, `reset-${tag(host, id)}.handoff`);

/** What the new session's first prompt loads: the Task's Handoff; `goOn`: the waiter types the continue word. */
export interface HandoffMark {
	task: string;
	repo: string;
	goOn?: boolean;
}

/** The waiter leaves it before /clear; the new session's start takes it (once, and only within the turn wait). */
export function takeHandoff(dir: string, host: HostName, id: string, now: number): HandoffMark | undefined {
	const path = handoffPath(dir, host, id);
	try {
		const fresh = now - statSync(path).mtimeMs < CLEAR_WAIT_MS;
		const mark = JSON.parse(readFileSync(path, 'utf8')) as HandoffMark;
		return fresh && typeof mark.task === 'string' && typeof mark.repo === 'string' ? { task: mark.task, repo: mark.repo, ...(mark.goOn && { goOn: true }) } : undefined;
	} catch {
		return undefined;
	} finally {
		rmSync(path, { force: true });
	}
}

/** Claims the session for one waiter: false when another waiter has it and is not stale. */
export function claimPending(dir: string, host: HostName, id: string, now: number): boolean {
	mkdirSync(dir, { recursive: true });
	const path = pendingPath(dir, host, id);
	try {
		if (now - statSync(path).mtimeMs < TURN_WAIT_MS) return false;
		rmSync(path, { force: true });
	} catch {
		// No claim yet.
	}
	try {
		closeSync(openSync(path, 'wx'));
		return true;
	} catch {
		return false;
	}
}

export const releasePending = (dir: string, host: HostName, id: string) => rmSync(pendingPath(dir, host, id), { force: true });

export interface WaiterDeps {
	driver: HostDriver;
	/** The meter's state folder: the meter state and the log. */
	dir: string;
	now: () => number;
	sleep: (ms: number) => void;
}

/** The Reset itself, run by the waiter; the entry it returns is also logged. */
export function runReset(job: ResetJob, deps: WaiterDeps): ResetEntry {
	const { driver, dir } = deps;
	const base = { at: deps.now(), repo: job.repo, task: job.task, model: job.model, context: job.context, from: job.session, trigger: job.trigger, goOn: job.goOn };
	const fail = (reason: string): ResetEntry => ({ ...base, kind: 'failed', reason });
	let entry: ResetEntry;
	try {
		entry = steps();
	} catch (error) {
		entry = fail(errorText(error));
	} finally {
		releasePending(dir, job.host, job.id);
	}
	logReset(dir, entry);
	return entry;

	function steps(): ResetEntry {
		try {
			driver.waitTurnEnd(job.id, TURN_WAIT_MS);
		} catch (error) {
			return fail(`the turn did not end: ${errorText(error)}`);
		}
		if (driver.agentSession(job.id) !== job.session) return fail('the session runs another conversation now; nothing typed');
		mkdirSync(dir, { recursive: true });
		const mark = handoffPath(dir, job.host, job.id);
		writeFileSync(mark, JSON.stringify({ task: job.task, repo: job.repo, ...(job.goOn && { goOn: true }) } satisfies HandoffMark));
		driver.prompt(job.id, '/clear');
		const next = waitFor(() => driver.agentSession(job.id), (id) => !!id && id !== job.session);
		if (!next) {
			rmSync(mark, { force: true });
			return fail('/clear showed no new session id');
		}
		const { level: _, ...carried } = readState(dir, job.session);
		writeState(dir, next, { ...carried, level: 0 });
		if (!job.goOn) return { ...base, kind: 'reset', to: next };
		// Typed before the new session's start has run, the prompt would find no wake and load no Handoff.
		if (!waitFor(() => !existsSync(mark), (taken) => taken)) {
			rmSync(mark, { force: true });
			return { ...fail('the new session did not take the Handoff marker; nothing typed, so it waits for the Operator'), to: next };
		}
		const prompt = continuePrompt(job.task, job.repo);
		try {
			driver.prompt(job.id, prompt);
		} catch (error) {
			return { ...fail(`cleared, but "${prompt}" was not sent: ${errorText(error)}`), to: next };
		}
		return { ...base, kind: 'reset', to: next };
	}

	/** Polls `read` until `done` holds or CLEAR_WAIT_MS pass; the last value read when it holds, else undefined. */
	function waitFor<T>(read: () => T, done: (value: T) => boolean): T | undefined {
		const until = deps.now() + CLEAR_WAIT_MS;
		for (let value = read(); ; value = read()) {
			if (done(value)) return value;
			if (deps.now() >= until) return undefined;
			deps.sleep(POLL_MS);
		}
	}
}

export const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Starts `kalfa meter reset-wait` detached, so it outlives the command and the turn; its output goes to a log next to the state. */
export type SpawnWaiter = (job: ResetJob, dir: string) => void;

export const spawnWaiter: SpawnWaiter = (job, dir) => {
	mkdirSync(dir, { recursive: true });
	const log = openSync(join(dir, `reset-${tag(job.host, job.id)}.log`), 'w');
	const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, 'meter', 'reset-wait', JSON.stringify(job)], { detached: true, stdio: ['ignore', log, log] });
	child.unref();
	closeSync(log);
};
