// A result that waits (ADR 0005, amended 2026-12-12 and 2026-12-13): what ended
// while the Operator did not look, kept for a session the Operator talks to
// until a prompt there brings it (modules/requests/results.ts): the closed Task
// of a worker or an orchestrator, or the end of a request thread. Each result is
// a file of its own, so two that are left at the same moment both stay:
// `<cache>/results/<agent>.<host session>.<time>-<id>.json`.
// Where a session lives to take it, the session host types a prompt for the
// result, which names it by its id. The file is what makes it come once: a
// prompt that names a result with no file comes too late, since a prompt before
// it brought that result.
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
	/** What a prompt names it by; none in one that an older kalfa left, which no prompt names. */
	id: z.string().optional(),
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

/** Leaves a result for its session and returns its id; written whole under a hidden name first, so no reader sees half a file. */
export function leaveResult(env: NodeJS.ProcessEnv, { agent, session, text }: Omit<Result, 'at' | 'id'>, now = Date.now()): string {
	const dir = resultsDir(env);
	mkdirSync(dir, { recursive: true });
	const id = randomUUID().slice(0, 8);
	const hidden = join(dir, `.${id}`);
	writeFileSync(hidden, `${JSON.stringify(resultSchema.parse({ id, agent, session, text, at: now }))}\n`);
	renameSync(hidden, join(dir, `${agent}.${session ? hostTag(session) : NO_SESSION}.${now}-${id}.json`));
	prune(dir, now);
	return id;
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

/** The start of a prompt that brings a result, after `kalfa `; a POSIX extended regex too, since the shim matches it. */
export const NAMES_RESULT = '[a-z]+ result ([0-9a-f]{8}): ';

/** What the raw hook payload of such a prompt holds (`ModuleDefinition.filters`): a JSON text that starts with it. */
export const RESULT_PROMPT_FILTER = `"kalfa ${NAMES_RESULT}`;

const RESULT_PROMPT = new RegExp(`^kalfa ${NAMES_RESULT}([^,:]*)`);

/** The prompt that brings the result `id` of the work of a `kind` (worker, orchestrator, request); `said` starts with what ended, up to the first comma or colon. */
export const promptOfResult = (kind: string, id: string, said: string): string => `kalfa ${kind} result ${id}: ${said}`;

/** The result a prompt brings, and what ended; none for any other prompt, also one of an older kalfa, which names no id. */
export function resultOfPrompt(prompt: string): { id: string; what: string } | undefined {
	const [, id, what] = RESULT_PROMPT.exec(prompt) ?? [];
	return id === undefined || what === undefined ? undefined : { id, what };
}
