// Auto mode's Reset: at a logical point (a Section close the agent marks as a
// work switch, a Task close, `kalfa meter reset`), a /clear typed into the
// session by its host (host.ts: booster or Herdr) without the Operator, once
// the agent's turn has ended by itself; the Reset never cuts a turn short.
// The point starts a detached waiter (`kalfa meter reset-wait`), because the
// session cannot clear itself while its turn runs: the waiter waits for the
// turn to end, leaves the Handoff marker for the new session, types /clear,
// waits for a new agent session id (the proof that it cleared) and carries
// the meter state to it. Then it waits until the new session's start has
// taken the marker, so the session's wakes are written, and types the
// continue word that names the Task; the Core loads the Handoff from the
// session's line of work. Every Reset goes on by itself (Operator,
// 2026-12-11): a session cleared to wait showed the Operator nothing to go on
// with until they typed "continue", so a Next that waits for the Operator is
// asked by the new session at once (handlers.ts).
//   /clear is typed at once or not at all. A host that keeps it until the
// Operator's unsent text is gone would deliver it after their next prompt and
// clear the conversation they are in. So the host refuses a /clear that it
// cannot type at this moment (host.ts), and the waiter takes the marker back
// and tries again, up to READY_WAIT_MS after the turn's end. Once the
// conversation goes on, the Reset is dropped and nothing is typed. The sign
// that decides is kalfa's own prompt hook: it runs before a turn's first
// request and sees every turn since the point itself, and it takes the
// waiter's claim away (claim.ts, handlers.ts), as a compaction does. The
// second sign is the host's idle time, for a hook that did not run. Herdr, and
// a booster from before `prompt -if-ready`, cannot refuse; they type /clear as
// any prompt.
//   Each Reset, keep, drop and failure goes to resets.jsonl with the facts
// known then; the usage report measures its cost and saving from the
// transcripts later.
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { continuePrompt } from '../../src/core/continue-word.ts';
import { hostSessionSchema, hostTag } from '../../src/core/host-session.ts';
import { errorText } from '../herdr/launcher.ts';
import { CLAIM_MS, holdsClaim, releaseClaim } from './claim.ts';
import type { HostDriver, HostName } from './host.ts';
import { readState, writeState } from './state.ts';

/** How long the waiter waits for the turn to end: as long as its claim holds. */
export const TURN_WAIT_MS = CLAIM_MS;
/**
 * How long after the turn's end /clear may still be typed. Long enough for a
 * text written beside other work, and shorter than the pause after which a
 * /clear in a session the Operator comes back to would surprise them.
 */
export const READY_WAIT_MS = 30 * 60_000;
/** The pause after a refused /clear: it doubles from the first (the host wants a moment of quiet after a turn) to the last, since each try starts two programs. */
const FIRST_PAUSE_MS = 1000;
const LAST_PAUSE_MS = 15_000;
/** An idle time that starts this long after the turn's end is another turn's end, not the same one settling. */
const SETTLE_MS = 5000;
/** How long /clear may take to show a new session id. */
export const CLEAR_WAIT_MS = 60_000;
const POLL_MS = 500;

/** What started a Reset: a Section close with --switch, a Task close, or `kalfa meter reset`. */
export const RESET_TRIGGERS = ['switch', 'task', 'command'] as const;

/** What a logical point hands the waiter: the host session, and the conversation in it that the Reset clears. */
export const resetJobSchema = hostSessionSchema.extend({
	session: z.string().min(1),
	/** The waiter's claim on the host session (claim.ts). */
	claim: z.string().min(1),
	repo: z.string(),
	task: z.string(),
	model: z.string(),
	context: z.number(),
	trigger: z.enum(RESET_TRIGGERS),
});

export type ResetJob = z.infer<typeof resetJobSchema>;
export type ResetTrigger = ResetJob['trigger'];

const entrySchema = z.object({
	at: z.number(),
	/**
	 * `dropped`: the conversation went on before /clear could be typed, which is no fault. `skip`: an older form of
	 * `keep` that came with the agent's estimate of the requests left.
	 */
	kind: z.enum(['reset', 'keep', 'skip', 'dropped', 'failed']),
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
	/** Entries until 2026-12-11, when a Reset could wait for the Operator: whether it went on by itself. */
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

const handoffPath = (dir: string, host: HostName, id: string) => join(dir, `reset-${hostTag({ host, id })}.handoff`);

/** What the new session's first prompt loads: the Task's Handoff; `trigger` names the point in the notice. */
const handoffMarkSchema = z.object({ task: z.string(), repo: z.string(), trigger: z.enum(RESET_TRIGGERS) });

export type HandoffMark = z.infer<typeof handoffMarkSchema>;

/** The waiter leaves it right before each /clear it types; the new session's start takes it (once, and only within the wait for the new session). */
export function takeHandoff(dir: string, host: HostName, id: string, now: number): HandoffMark | undefined {
	const path = handoffPath(dir, host, id);
	try {
		if (now - statSync(path).mtimeMs >= CLEAR_WAIT_MS) return undefined;
		const mark = handoffMarkSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')));
		return mark.success ? mark.data : undefined;
	} catch {
		return undefined;
	} finally {
		rmSync(path, { force: true });
	}
}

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
	const base = { at: deps.now(), repo: job.repo, task: job.task, model: job.model, context: job.context, from: job.session, trigger: job.trigger };
	const fail = (reason: string): ResetEntry => ({ ...base, kind: 'failed', reason });
	const drop = (reason: string): ResetEntry => ({ ...base, kind: 'dropped', reason: `${reason}; nothing typed` });
	const mark = handoffPath(dir, job.host, job.id);
	/** The marker is this waiter's: a later waiter's is not its to remove. */
	let marked = false;
	let entry: ResetEntry;
	try {
		entry = steps();
	} catch (error) {
		entry = fail(errorText(error));
	} finally {
		unmark();
		releaseClaim(dir, job, job.claim);
	}
	logReset(dir, entry);
	return entry;

	function steps(): ResetEntry {
		try {
			driver.waitTurnEnd(job.id, TURN_WAIT_MS);
		} catch (error) {
			return claimGone() ?? fail(`the turn did not end: ${errorText(error)}`);
		}
		const ended = clear();
		if (ended) return ended;
		const next = waitFor(() => driver.view(job.id).agent, (id) => !!id && id !== job.session);
		if (!next) return fail('/clear showed no new session id');
		const { level: _, ...carried } = readState(dir, job.session);
		writeState(dir, next, { ...carried, level: 0 });
		// Typed before the new session's start has run, the prompt would find no wake and load no Handoff.
		if (!waitFor(() => !existsSync(mark), (taken) => taken)) {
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

	/** Types /clear as soon as the session can take it; the entry that ends the Reset when that does not come. */
	function clear(): ResetEntry | undefined {
		const turnEnd = deps.now();
		const until = Math.min(turnEnd + READY_WAIT_MS, base.at + TURN_WAIT_MS);
		for (let pause = FIRST_PAUSE_MS; ; pause = Math.min(pause * 2, LAST_PAUSE_MS)) {
			const dropped = claimGone() ?? movedOn(turnEnd);
			if (dropped) return dropped;
			writeMark();
			const refused = driver.promptIfReady(job.id, '/clear');
			if (refused === undefined) return undefined;
			unmark();
			if (deps.now() >= until) return fail(`the session could not take /clear for ${Math.round((deps.now() - turnEnd) / 60_000)} min after its turn (${refused}); nothing typed`);
			deps.sleep(pause);
		}
	}

	/** The first sign: a hook took the claim away when the conversation went on. */
	function claimGone(): ResetEntry | undefined {
		return holdsClaim(dir, job, job.claim) ? undefined : drop('the conversation went on with a new turn or a compaction');
	}

	/** The second sign: what the host shows, for a turn whose hook did not run. */
	function movedOn(turnEnd: number): ResetEntry | undefined {
		const { agent, idleSince } = driver.view(job.id);
		if (agent !== job.session) return drop('the session runs another conversation now');
		if (idleSince !== undefined && idleSince > turnEnd + SETTLE_MS) return drop('the agent worked again after its turn ended');
		return undefined;
	}

	function writeMark(): void {
		marked = true;
		writeFileSync(mark, JSON.stringify({ task: job.task, repo: job.repo, trigger: job.trigger } satisfies HandoffMark));
	}

	function unmark(): void {
		if (marked) rmSync(mark, { force: true });
		marked = false;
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
	const log = openSync(join(dir, `reset-${hostTag(job)}.log`), 'w');
	const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, 'meter', 'reset-wait', JSON.stringify(job)], { detached: true, stdio: ['ignore', log, log] });
	child.unref();
	closeSync(log);
};
