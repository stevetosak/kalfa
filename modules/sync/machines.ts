// The Operator's machines (ADR 0004): what each one last said of itself, and
// which of them is in use. Each has a ref of its own on the remote of the Shared
// home, with one commit without a parent that the machine replaces
// (machine-ref.ts) and that comes into every home with the fetch of the branch.
// It holds the number of the home's format, the machine's state, and for each
// checkout with unfinished code the manifest of its Code bundle; nothing of a
// Local project is in it. The code itself is in refs of its own, since a bundle
// can be too large for the time that a session start has. Here it is only read,
// from this machine's own copy of the refs, so an answer is quick and never asks
// the remote.
//
// The machine in use is the one where the Operator typed last. It is a mark and
// no lock: it decides where a request session starts, and it refuses nothing.
// The newest time wins, by the clocks of the two machines. Where one of them
// runs ahead by some minutes, it keeps the mark for as long after a prompt on
// the other one, and a thread can wait that long or get a session on each.
import { existsSync, mkdirSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { KalfaError } from '../../src/core/errors.ts';
import { hostSessionSchema } from '../../src/core/host-session.ts';
import { machineName, thisMachine } from '../../src/core/machine-name.ts';
import { isProjectKey } from '../../src/core/memory/home.ts';
import { homeFormat, newerFormat, parseFormat } from '../../src/core/memory/home-format.ts';
import { FORMAT_FILE, KNOWN_MACHINES, machinesBehind } from '../../src/core/memory/home-raise.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { recordId } from '../../src/core/memory/record.ts';
import { oneLine } from '../../src/core/one-line.ts';
import { ago } from '../../src/core/recap.ts';
import { loadSettings, machineField } from '../../src/core/settings.ts';
import { parseVersioned, type VersionedFormat } from '../../src/core/versioned-file.ts';
import { CHECKOUT_ID } from './checkout-store.ts';
import { type CodeBundle, codeBundleFormat } from './code-bundle.ts';
import type { Git } from './git-run.ts';
import { homeGit, readBlobs } from './home-git.ts';
import { isSyncOn } from './settings.ts';
import { readOwnRef, typedPath } from './sync-folder.ts';

export { FORMAT_FILE, KNOWN_MACHINES };

/** Where the machines' refs are on the remote, one by the name of each machine. */
export const MACHINES = 'refs/kalfa/machines/';

/** Where the unfinished code is on the remote: `<machine>/<checkout>`, each with one commit without a parent that holds the git bundle. No fetch asks for it but that of `kalfa sync pickup`. */
export const CODE = 'refs/kalfa/code/';
export const CODE_FILE = 'code.bundle';

/** The files of a machine's ref beside FORMAT_FILE, the number of their format: the state; then a folder for each checkout with unfinished code, which has the manifest of its bundle, or says that it has none. */
export const STATE_FILE = 'machine.yaml';
export const BUNDLES = 'bundles';
export const MANIFEST_FILE = 'bundle.yaml';
export const HELD_FILE = 'held.yaml';

const time = z.iso.datetime({ offset: true });

const workSchema = z.strictObject({
	role: z.enum(['worker', 'request', 'orchestrator']),
	host: hostSessionSchema.shape.host,
	/** The host's id of the session. */
	id: z.string().min(1),
	/** The project it works in, a Shared one. */
	project: z.string().refine(isProjectKey, 'a project is named by its key, such as github.com/owner/repo'),
	/** The Task of a worker or an orchestrator. */
	task: z.string().min(1).optional(),
	/** The request threads of a request session. */
	threads: z.array(recordId).min(1).optional(),
});
/** A session that was in work on a machine: it lived, and its Task was open or its thread had not ended. */
export type WorkSession = z.infer<typeof workSchema>;

const stateSchema = z.strictObject({
	schema: z.literal(1),
	machine: machineField,
	/** Tells two machines with one name apart. */
	id: z.string().min(1),
	/** When the Shared home there was last in step with the remote. */
	synced: time.optional(),
	/** When the Operator last typed a prompt there. */
	prompt: time.optional(),
	/** The worker, request and orchestrator sessions in work; none when the session host could not be asked. */
	sessions: z.array(workSchema).optional(),
});
export type MachineState = z.infer<typeof stateSchema>;

export const machineFormat: VersionedFormat<MachineState> = { name: 'state of a machine', current: 1, schema: stateSchema };

/** The state as the file of the ref has it. */
export const machineText = (state: MachineState): string => stringify(state);

const heldSchema = z.strictObject({
	schema: z.literal(1),
	project: z.string().refine(isProjectKey, 'a project key'),
	branch: z.string().min(1).optional(),
	task: z.string().min(1).optional(),
});
/** Unfinished code that did not go out. The machine itself knows why, and says it there alone. */
export type HeldCode = z.infer<typeof heldSchema>;

export const heldFormat: VersionedFormat<HeldCode> = { name: 'code that did not go out', current: 1, schema: heldSchema };
export const heldText = (held: HeldCode): string => stringify(held);

/** The unfinished code of one checkout of another machine. */
export interface OtherCode {
	/** The name of the checkout there. */
	checkout: string;
	bundle?: CodeBundle;
	held?: HeldCode;
	/** Why what it says cannot be read here. */
	problem?: string;
}

/** What another machine last said of itself. */
export interface OtherMachine {
	name: string;
	/** When it said so, by its own clock. */
	at: string;
	/** None when it cannot be read here. */
	state?: MachineState;
	/** Why not. */
	problem?: string;
	/** Its unfinished code, the newest first; none when there is none. */
	code?: OtherCode[];
}

export interface Machines {
	/** This machine. */
	here: string;
	/** When the Operator last typed here. */
	prompt?: string;
	/** The others that this one knows, by name. */
	others: OtherMachine[];
	/** The ref with the name of this machine, when another one wrote it: the two have one name. */
	twin?: OtherMachine;
	/** The name of the machine in use; this one while it knows no prompt on another. */
	inUse: string;
}

/** The most characters of the reason why a state cannot be read. */
const PROBLEM_MAX = 200;

/** Runs `read`; what cannot be read gives the reason as one line. */
function orProblem<T extends object>(read: () => T): T | { problem: string } {
	try {
		return read();
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { problem: oneLine(error.message, PROBLEM_MAX) };
	}
}

/** The unfinished code that a machine names in `commit`. One entry that cannot be read takes no other with it. */
function codeIn(git: Git, commit: string): OtherCode[] {
	const files = git.run(['ls-tree', '-r', commit, `${BUNDLES}/`]).split('\n').flatMap((line) => {
		const [, blob, checkout, file] = /^\d+ blob (\w+)\t[^/]+\/([^/]+)\/([^/]+)$/.exec(line) ?? [];
		return blob && CHECKOUT_ID.test(checkout!) ? [{ blob, checkout: checkout!, file: file! }] : [];
	});
	const texts = readBlobs(git, files.map(({ blob }) => blob));
	const read = files.flatMap(({ blob, checkout, file }): OtherCode[] => {
		const text = texts.get(blob)!.toString('utf8');
		if (file === MANIFEST_FILE) return [{ checkout, ...orProblem(() => ({ bundle: parseVersioned(text, MANIFEST_FILE, codeBundleFormat) })) }];
		if (file === HELD_FILE) return [{ checkout, ...orProblem(() => ({ held: parseVersioned(text, HELD_FILE, heldFormat) })) }];
		return [];
	});
	return read.sort((a, b) => (b.bundle?.made ?? '').localeCompare(a.bundle?.made ?? ''));
}

/** What the machine `name` says of itself in `commit`, which is of the time `at`. */
export function readMachine(git: Git, name: string, commit: string, at: string): OtherMachine {
	const file = (path: string) => git.run(['cat-file', 'blob', `${commit}:${path}`]);
	const said = orProblem(() => {
		const newer = newerFormat(parseFormat(file(FORMAT_FILE), FORMAT_FILE));
		if (newer) return { problem: newer };
		const state = parseVersioned(file(STATE_FILE), STATE_FILE, machineFormat);
		const code = codeIn(git, commit);
		return { state, ...(code.length && { code }) };
	});
	return { name, at, ...said };
}

/** Every machine with a ref in the home of `git`, this one too. */
export function knownMachines(git: Git): OtherMachine[] {
	const refs = git.run(['for-each-ref', '--format=%(objectname) %(committerdate:unix) %(refname)', KNOWN_MACHINES]).split('\n').filter(Boolean);
	return refs.map((line) => {
		const [commit, at, ref] = line.split(' ') as [string, string, string];
		return readMachine(git, ref.slice(KNOWN_MACHINES.length), commit, new Date(Number(at) * 1000).toISOString());
	});
}

/** When the Operator last typed a prompt on this machine, as the shim noted it; none before the first one. */
export function lastPrompt(home: string): string | undefined {
	const ms = statSync(typedPath(home), { throwIfNoEntry: false })?.mtimeMs;
	return ms ? new Date(Math.floor(ms)).toISOString() : undefined;
}

/** Makes the file in which the shim notes the prompts, with no time in it yet; the shim writes to none that is not there, so a machine that does not sync gets none. */
export function openPromptNote(home: string): void {
	const path = typedPath(home);
	if (existsSync(path)) return;
	const made = `${path}.${process.pid}`;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(made, '');
	utimesSync(made, 0, 0);
	renameSync(made, path);
}

const isNewer = (a: string | undefined, b: string | undefined): boolean => a !== undefined && (b === undefined || Date.parse(a) > Date.parse(b));

/** The machines as this one knows them; none on a machine that does not sync. */
export function machinesOf(env: NodeJS.ProcessEnv): Machines | undefined {
	const home = isSyncOn(loadSettings(env)) ? twoHomes(env)?.shared : undefined;
	if (!home || !existsSync(join(home, '.git'))) return undefined;
	const here = machineName(env).name;
	const known = knownMachines(homeGit(home));
	const named = known.find(({ name }) => name === here);
	const twin = named && (!named.state || named.state.id !== readOwnRef(home)?.id) ? named : undefined;
	const others = known.filter(({ name }) => name !== here);
	const prompt = lastPrompt(home);
	const last = others.reduce<{ name: string; prompt?: string }>((best, { name, state }) => (isNewer(state?.prompt, best.prompt) ? { name, prompt: state!.prompt } : best), { name: here, prompt });
	return { here, prompt, others, ...(twin && { twin }), inUse: last.name };
}

/** The other machines whose kalfa is too old for the Shared home as it is here: they take nothing in before they are updated. None while the number of the home cannot be read. */
export function oldKalfaOn(env: NodeJS.ProcessEnv, home: string): string[] {
	const here = thisMachine(env);
	const format = orProblem(() => ({ number: homeFormat(home) }));
	return 'number' in format && format.number !== undefined ? machinesBehind(home, format.number).filter((name) => name !== here) : [];
}

// In words.

const ROLES: Record<WorkSession['role'], string> = { worker: 'a worker', orchestrator: 'an orchestrator', request: 'a request session' };

/** A session in work, with what it works on. */
export function workWords({ role, project, task, threads }: WorkSession): string {
	const on = task ? ` on Task ${task}` : threads ? ` on request ${threads.join(', ')}` : '';
	return `${ROLES[role]}${on} (${project.slice(project.lastIndexOf('/') + 1)})`;
}

/** A state that is this much newer than the last sync there says that something holds that machine's sync up. */
const HELD_MS = 10 * 60_000;

/** When the machine was last heard of: `last synced 2 hours ago`. */
export function heardWords({ at, state }: OtherMachine, now: Date): string {
	const synced = state?.synced;
	const held = !synced || Date.parse(at) - Date.parse(synced) > HELD_MS;
	return `${synced ? `last synced ${ago(new Date(synced), now)}` : 'it has not synced to its end yet'}${held ? `, last heard of ${ago(new Date(at), now)}` : ''}`;
}

/** Which machine is in use, and since when, for a command that leaves something to it. */
export function inUseWords({ here, prompt, others, inUse }: Machines, now = new Date()): string {
	const last = inUse === here ? prompt : others.find(({ name }) => name === inUse)?.state?.prompt;
	return `${inUse} is the machine in use${last ? ` (the Operator typed there last, ${ago(new Date(last), now)})` : ''}`;
}

/** The sessions in work that a line names; the command shows them all. */
const SHOWN = 4;

function sessionsWords(sessions: readonly WorkSession[] | undefined, shown: number): string {
	if (!sessions) return 'what is in work there is not known, since its session host did not answer';
	if (!sessions.length) return 'no worker, orchestrator or request session in work';
	const more = sessions.length > shown ? ` and ${sessions.length - shown} more` : '';
	return `in work: ${sessions.slice(0, shown).map(workWords).join(', ')}${more}`;
}

/** What another machine last said of itself, in one line. */
export function machineLine(machine: OtherMachine, { now = new Date(), shown = SHOWN } = {}): string {
	const { name, state, problem } = machine;
	return state ? `Machine ${name}: ${heardWords(machine, now)}; ${sessionsWords(state.sessions, shown)}.` : `Machine ${name}: what it says of itself cannot be read here: ${problem}`;
}

/** What to do about two machines with one name. */
export const twinHelp = (name: string): string => `Two machines need two names: machine: in the settings of one of them. If it is an old state of this machine: kalfa sync forget ${name} --yes`;

/** That two machines have one name, which stops what both say. */
export const twinLine = ({ name, problem }: OtherMachine): string => `The remote has something under the name of this machine, ${name}, that this machine did not write${problem ? `, and it cannot be read here (${problem})` : ''}: another machine has the same name, or kalfa was installed here anew. Until that is put right this machine says nothing of itself to the others.`;

/** A machine that said nothing for this long has no line at a session start. */
const SILENT_MS = 30 * 24 * 3_600_000;

/** The lines on the other machines, for a session start and `kalfa setup doctor`. */
export function machinesLines({ others, twin }: Machines, now = new Date()): string[] {
	return [...others.filter(({ at }) => now.getTime() - Date.parse(at) < SILENT_MS).map((machine) => machineLine(machine, { now })), ...(twin ? [`${twinLine(twin)} ${twinHelp(twin.name)}`] : [])];
}
