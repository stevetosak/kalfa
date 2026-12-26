// What the sync keeps of its own: a folder beside the Shared home, which no
// commit of the home ever holds. Its lock, so that one sync runs at a time; what
// it last did; the hosts it has met; when the Operator last typed here, and what
// tells this machine's ref from another's; and, while a merge waits for a person,
// the worktree of that merge with a note of what is to be joined.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { waitingMergeDir } from '../../src/core/memory/home-conflict.ts';
import { blockSchema, blocksSchema, type Found, foundOf, passingSchema, type Trouble } from './trouble.ts';

const folder = (home: string): string => `${home}.sync`;

export const lockPath = (home: string): string => join(folder(home), 'lock');
/** The lock of the one process that waits for the idle minutes (idle.ts). */
export const waiterPath = (home: string): string => join(folder(home), 'waiter');
/** Empty; its time says when something last happened here that the idle minutes count from. */
export const workPath = (home: string): string => join(folder(home), 'work');
/** The lock of the one process that sends the state of this machine (machine-ref.ts). A session start takes the one above, so it never waits for that. */
export const machineLockPath = (home: string): string => join(folder(home), 'machine');
/** Its time says when the Operator last typed a prompt on this machine. The shim writes it, and only where it is there (src/cli/kalfa-hook.sh). */
export const typedPath = (home: string): string => join(folder(home), 'typed');
export const knownHostsPath = (home: string): string => join(folder(home), 'known_hosts');
/** The worktree a merge is made in. It is there after a sync only when that merge waits for a person. */
export const mergeDir = waitingMergeDir;
/** The worktree that `kalfa sync export` bundles from; it has no files. */
export const exportDir = (home: string): string => join(folder(home), 'export');
/** Where `kalfa sync init` makes a home before it is the live one. */
export const newHomeDir = (home: string): string => join(folder(home), 'new');
/** What a session that the Operator talks to had of a project, by its key (news.ts). */
export const seenPath = (home: string, key: string): string => join(folder(home), 'seen', encodeURIComponent(key));
/** A folder for each checkout with unfinished code (checkout-store.ts). */
export const codeDir = (home: string): string => join(folder(home), 'code');
/** The repository that has what this machine last sent of itself and of its code (sent-refs.ts). Not the home, which would keep each of these objects. */
export const sentDir = (home: string): string => join(folder(home), 'sent.git');
/** The lock of the one `kalfa sync pickup` that runs, its folder, which each run makes anew, and the worktree that it is making (new-worktree.ts). */
export const pickupLockPath = (home: string): string => join(folder(home), 'pickup.lock');
export const pickupDir = (home: string): string => join(folder(home), 'pickup');
export const makingPath = (home: string): string => join(folder(home), 'making.json');
const proofPath = (home: string): string => join(folder(home), 'private.json');
const ownPath = (home: string): string => join(folder(home), 'machine.json');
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
	/** What a person does about `unsent`, where it does not say so. */
	wayOut: z.string().optional(),
	/** The same for a program: what waits for a person, by the step of a sync that it stops, until a sync comes past that step. A merge that waits has its own file. */
	blocks: blocksSchema.optional(),
	/** Why the last one did not come to its end, when the next one goes on by itself. */
	passing: passingSchema.optional(),
});
export type SyncState = z.infer<typeof stateSchema>;

const proofSchema = z.object({ remote: z.string(), at: time });
/** The remote that last refused a read without a login, and when it did. */
export type PrivateProof = z.infer<typeof proofSchema>;

const ownSchema = z.object({
	/** Tells this installation of kalfa apart from another one whose machine has the same name. */
	id: z.string().min(1),
	/** Why the state of this machine did not go out at the last try. */
	fault: z.string().optional(),
	/** The same for a program: what waits for a person until a send comes to its end, and what the next one goes on with by itself. */
	block: blockSchema.optional(),
	passing: passingSchema.optional(),
});
/** What this machine keeps of its own ref on the remote. */
export type OwnRef = z.infer<typeof ownSchema>;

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
export function readJson<T>(path: string, schema: z.ZodType<T>): T | undefined {
	try {
		return schema.safeParse(JSON.parse(readFileSync(path, 'utf8'))).data;
	} catch {
		return undefined;
	}
}

export function writeJson(path: string, data: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	// Two processes can write one file at the same moment; each puts its own in place.
	const whole = `${path}.${process.pid}.new`;
	writeFileSync(whole, `${JSON.stringify(data, undefined, '\t')}\n`);
	renameSync(whole, path);
}

export const readState = (home: string): SyncState => readJson(statePath(home), stateSchema) ?? {};

/** Changes what is kept; only the sync that holds the lock does. */
export const noteState = (home: string, change: Partial<SyncState>): void => writeJson(statePath(home), { ...readState(home), ...change });

/** A file of its own, since the branch and the machine's ref ask for it under two locks. */
export const readProof = (home: string): PrivateProof | undefined => readJson(proofPath(home), proofSchema);
export const noteProof = (home: string, proof: PrivateProof): void => writeJson(proofPath(home), proof);
export const dropProof = (home: string): void => rmSync(proofPath(home), { force: true });

/** Made with the first look at it; whoever writes holds the lock of the machine's ref, but for the first one. */
export function ownRef(home: string): OwnRef {
	const known = readJson(ownPath(home), ownSchema);
	if (known) return known;
	const made = { id: randomUUID().slice(0, 8) };
	writeJson(ownPath(home), made);
	return made;
}
/** Notes what came of the last send: nothing stood in the way, or `fault` did. */
export function noteOwnRef(home: string, fault?: { trouble: Trouble; reason: string; wayOut?: string }): void {
	const { id, block: before } = ownRef(home);
	if (!fault) return writeJson(ownPath(home), { id });
	const { trouble, reason, wayOut } = fault;
	const { block = before, passing }: Found = foundOf(trouble, { reason, wayOut }, [before]);
	const own: OwnRef = { id, fault: [reason, wayOut].filter(Boolean).join(' '), block, passing };
	writeJson(ownPath(home), own);
}
/** Whether there is one yet, without making it. */
export const readOwnRef = (home: string): OwnRef | undefined => readJson(ownPath(home), ownSchema);

/** The merge that waits for a person, if one does. A worktree without a note is what a killed sync left, and a note without its worktree was taken away by hand. */
export const readStop = (home: string): Stop | undefined => (existsSync(join(mergeDir(home), '.git')) ? readJson(stopPath(home), stopSchema) : undefined);

export const writeStop = (home: string, stop: Stop): void => writeJson(stopPath(home), stop);
