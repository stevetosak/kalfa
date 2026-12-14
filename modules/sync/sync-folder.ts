// What the sync keeps of its own: a folder beside the Shared home, which no
// commit of the home ever holds. Its lock, so that one sync runs at a time; what
// it last did; the hosts it has met; and, while a merge waits for a person, the
// worktree of that merge with a note of what is to be joined.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';

const folder = (home: string): string => `${home}.sync`;

export const lockPath = (home: string): string => join(folder(home), 'lock');
/** The lock of the one process that waits for the idle minutes (idle.ts). */
export const waiterPath = (home: string): string => join(folder(home), 'waiter');
/** Empty; its time says when something last happened here that the idle minutes count from. */
export const workPath = (home: string): string => join(folder(home), 'work');
export const knownHostsPath = (home: string): string => join(folder(home), 'known_hosts');
/** The worktree a merge is made in. It is there after a sync only when that merge waits for a person. */
export const mergeDir = (home: string): string => join(folder(home), 'merge');
/** Where `kalfa sync init` makes a home before it is the live one. */
export const newHomeDir = (home: string): string => join(folder(home), 'new');
const statePath = (home: string): string => join(folder(home), 'state.json');
const stopPath = (home: string): string => join(folder(home), 'stop.json');

const time = z.iso.datetime({ offset: true });

const stateSchema = z.object({
	/** When a sync last asked the remote, whatever came of it. */
	tried: time.optional(),
	/** When one last had all that the remote had in the live home. */
	taken: time.optional(),
	/** When one last did all it was to do. */
	synced: time.optional(),
	/** Why the last one did not take in what the remote has; a merge that waits for a person has its own file. */
	fault: z.string().optional(),
	/** Why the last one that was to send did not. One that only takes keeps it. */
	unsent: z.string().optional(),
	/** The remote that last refused a read without a login, and when it did. */
	private: z.object({ remote: z.string(), at: time }).optional(),
});
export type SyncState = z.infer<typeof stateSchema>;

const stoppedFile = z.object({
	/** Its path in the home. */
	path: z.string(),
	/** `conflict`: git could not join the two texts; `fault`: the joined text cannot be used. */
	kind: z.enum(['conflict', 'fault']),
	/** What is wrong, as a line. */
	why: z.string(),
});
export type StoppedFile = z.infer<typeof stoppedFile>;

const stopSchema = z.object({
	at: time,
	/** The commit of this machine and the one it is merged with. */
	ours: z.string(),
	theirs: z.string(),
	files: z.array(stoppedFile).min(1),
});
/** A merge that waits for a person. */
export type Stop = z.infer<typeof stopSchema>;

/** A file of the sync's own; one that is gone or cannot be read counts as none, since each can be made again. */
function readJson<T>(path: string, schema: z.ZodType<T>): T | undefined {
	try {
		return schema.safeParse(JSON.parse(readFileSync(path, 'utf8'))).data;
	} catch {
		return undefined;
	}
}

function writeJson(path: string, data: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	const whole = `${path}.new`;
	writeFileSync(whole, `${JSON.stringify(data, undefined, '\t')}\n`);
	renameSync(whole, path);
}

export const readState = (home: string): SyncState => readJson(statePath(home), stateSchema) ?? {};

/** Changes what is kept; only the sync that holds the lock does. */
export const noteState = (home: string, change: Partial<SyncState>): void => writeJson(statePath(home), { ...readState(home), ...change });

/** The merge that waits for a person, if one does. A worktree without a note is what a killed sync left, and a note without its worktree was taken away by hand. */
export const readStop = (home: string): Stop | undefined => (existsSync(join(mergeDir(home), '.git')) ? readJson(stopPath(home), stopSchema) : undefined);

export const writeStop = (home: string, stop: Stop): void => writeJson(stopPath(home), stop);
