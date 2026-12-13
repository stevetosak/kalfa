// A result that waits (ADR 0005, amended 2026-12-12): what ended while the
// Operator did not look, kept for a session the Operator talks to. Nothing is
// typed into such a session, so the result waits here until a prompt there
// brings it (modules/requests/results.ts): a worker's closed Task, or the end
// of a request thread. Each result is a file of its own, so two that are left
// at the same moment both stay:
// `<cache>/results/<agent>.<host session>.<time>-<random>.json`.
// The host's id of a session (host-session.ts) is the key, since the one who
// leaves the result knows no other and /clear does not change it. The shim
// reads only the file names: it starts Node for a prompt when a file names this
// session, or the Agent of this main session, which gets the results of its
// Agent's sessions that have ended. A result is removed only after it was given.
// Like the lines of work it is machine state in the cache: the Task Record or
// the thread holds the work itself.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AGENT_NAME } from './agents.ts';
import { type HostSession, hostSessionSchema, hostTag } from './host-session.ts';
import { machineCacheDir } from './machine-paths.ts';

const RESULTS_DIR = 'results';
/** A result no prompt has brought for this many days is removed. */
const RESULT_DAYS = 30;
/** The file name part of a result that names no session. */
const NO_SESSION = 'none';

// Not strict: a result left by a kalfa with one more field still arrives.
const resultSchema = z.object({
	/** The Agent of the session; its main session gets the result when that session does not live. */
	agent: z.string().regex(AGENT_NAME),
	/** The session it waits for; none when the work was started outside a session host. */
	session: hostSessionSchema.optional(),
	/** What the session reads: what ended, how, and the command that shows it. */
	text: z.string().min(1),
	/** When it was left, in ms. */
	at: z.number(),
});

export type Result = z.infer<typeof resultSchema>;

export interface WaitingResult extends Result {
	path: string;
}

export const resultsDir = (env: NodeJS.ProcessEnv): string => join(machineCacheDir(env), RESULTS_DIR);

function prune(dir: string, now: number): void {
	for (const name of readdirSync(dir)) {
		const at = statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs;
		if (at !== undefined && now - at > RESULT_DAYS * 86_400_000) rmSync(join(dir, name), { force: true });
	}
}

/** Leaves a result for its session; written whole under a hidden name first, so no reader sees half a file. */
export function leaveResult(env: NodeJS.ProcessEnv, { agent, session, text }: Omit<Result, 'at'>, now = Date.now()): void {
	const dir = resultsDir(env);
	mkdirSync(dir, { recursive: true });
	const id = randomUUID();
	const hidden = join(dir, `.${id}`);
	writeFileSync(hidden, `${JSON.stringify(resultSchema.parse({ agent, session, text, at: now }))}\n`);
	renameSync(hidden, join(dir, `${agent}.${session ? hostTag(session) : NO_SESSION}.${now}-${id.slice(0, 8)}.json`));
	prune(dir, now);
}

/** A broken result counts as none. */
function parseResult(path: string): WaitingResult[] {
	try {
		return [{ ...resultSchema.parse(JSON.parse(readFileSync(path, 'utf8'))), path }];
	} catch {
		return [];
	}
}

/** Every result that waits on this machine, the oldest first. */
export function waitingResults(env: NodeJS.ProcessEnv): WaitingResult[] {
	const dir = resultsDir(env);
	let names: string[];
	try {
		names = readdirSync(dir).filter((name) => name.endsWith('.json'));
	} catch {
		return [];
	}
	return names.flatMap((name) => parseResult(join(dir, name))).sort((a, b) => a.at - b.at || a.path.localeCompare(b.path));
}

/** Removes the results that were given. */
export function removeResults(results: readonly WaitingResult[]): void {
	for (const { path } of results) rmSync(path, { force: true });
}
