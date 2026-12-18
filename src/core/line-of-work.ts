// The line of work of a host session: the Task, and its repository, that the
// session worked on last. `kalfa planner task start`, `kalfa planner section close` and
// `kalfa planner task close` write it. It is keyed by the host's id of the session
// (host-session.ts), which /clear does not change, so "continue" after a
// /clear or a Reset loads the Task this session worked on, wherever the
// session's folder is. A session with no line of its own gets the lines of
// all sessions to choose from: nothing is guessed from the folder, the branch
// or old transcripts. Lines are machine state in the cache: a lost line only
// means that the Operator chooses from the list.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { type HostSession, hostSessionOf, hostTag } from './host-session.ts';
import { machineCacheDir } from './machine-paths.ts';

const LINES_DIR = 'lines';
/** A line that no session wrote for this many days is removed. */
const LINE_DAYS = 14;

const lineSchema = z.strictObject({
	task: z.string().min(1),
	/** The root of the repository or worktree whose Task Record it is. */
	repo: z.string().min(1),
	/** When the session wrote it last, in ms. */
	at: z.number(),
});

export type LineOfWork = z.infer<typeof lineSchema>;

/** A line, with the host session it belongs to (its file name part). */
export interface SessionLine extends LineOfWork {
	session: string;
}

const linesDir = (env: NodeJS.ProcessEnv) => join(machineCacheDir(env), LINES_DIR);

/** A broken line counts as none. */
function parseLine(path: string): LineOfWork | undefined {
	try {
		return lineSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
	} catch {
		return undefined;
	}
}

function prune(dir: string, now: number): void {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (now - statSync(path).mtimeMs > LINE_DAYS * 86_400_000) rmSync(path, { force: true });
	}
}

export function writeLine(env: NodeJS.ProcessEnv, session: HostSession, line: Omit<LineOfWork, 'at'>, now = Date.now()): void {
	const dir = linesDir(env);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${hostTag(session)}.json`), `${JSON.stringify({ task: line.task, repo: line.repo, at: now } satisfies LineOfWork)}\n`);
	prune(dir, now);
}

export const readLine = (env: NodeJS.ProcessEnv, session: HostSession): LineOfWork | undefined => parseLine(join(linesDir(env), `${hostTag(session)}.json`));

/** The lines of the host sessions on this machine that `keep` takes, the newest first. */
export function recentLines(env: NodeJS.ProcessEnv, limit: number, keep: (line: SessionLine) => boolean = () => true): SessionLine[] {
	const dir = linesDir(env);
	let names: string[];
	try {
		names = readdirSync(dir).filter((name) => name.endsWith('.json'));
	} catch {
		return [];
	}
	return names
		.flatMap((name) => {
			const line = parseLine(join(dir, name));
			return line ? [{ ...line, session: name.slice(0, -'.json'.length) }] : [];
		})
		.filter(keep)
		.sort((a, b) => b.at - a.at)
		.slice(0, limit);
}

/** Records the line of work of the host session this runs in; outside a host it does nothing. */
export function markLine(env: NodeJS.ProcessEnv, line: Omit<LineOfWork, 'at'>): void {
	const session = hostSessionOf(env);
	if (session) writeLine(env, session, line);
}
