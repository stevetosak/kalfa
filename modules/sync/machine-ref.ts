// This machine's refs on the remote (machines.ts): what it says of itself to the
// others, and the unfinished code of its checkouts. Each send replaces the one
// commit of a ref, which has no parent, so the remote keeps no history of it.
// What says that there is code and the code itself go out in one push, all of it
// or nothing, so no machine hears of code that is not there. They go beside the
// branch and not with it: a merge that waits for a person holds the branch alone.
import { isDeepStrictEqual } from 'node:util';
import type { HostOf } from '../../src/core/agent-host.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { machineName } from '../../src/core/machine-name.ts';
import { tryFileLock } from '../../src/core/memory/home-lock.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { hasTurns } from './checkout-store.ts';
import type { Git } from './git-run.ts';
import { commitOf, homeGit } from './home-git.ts';
import { sessionsInWork } from './in-work.ts';
import { type Deadline, timeLeft } from './limited-git.ts';
import { lookAtCheckouts, PUSH_MS } from './look.ts';
import { KNOWN_MACHINES, knownMachines, lastPrompt, type MachineState, openPromptNote, type OtherMachine, readMachine, twinHelp, twinLine } from './machines.ts';
import { type AskWithoutLogin, provePrivate } from './private-remote.ts';
import { Late, type RefChange, RemoteHome } from './remote-home.ts';
import { type Refs, SentRefs } from './sent-refs.ts';
import { type SyncTarget, syncTarget } from './settings.ts';
import { knownHostsPath, machineLockPath, noteOwnRef, type OwnRef, ownRef, readState } from './sync-folder.ts';
import { type Trouble, troubleOf } from './trouble.ts';

export interface MachineSend {
	/** Who knows the sessions of this machine (in-work.ts). */
	hostOf?: HostOf;
	/** The branch went out, so the last sync is another one. */
	branchSent?: boolean;
	/** Read what the other machines say too: nothing else does while the branch is held up. */
	fetch?: boolean;
	/** Look at every checkout that is stored here, not only at those with unfinished code or a turn since the last look. */
	all?: boolean;
	/** How long it may take as a whole, and how long it waits for another send. */
	limitMs?: number;
	waitMs?: number;
	/** How long large code may take beyond that (default CODE_MS). */
	codeMs?: number;
	ask?: AskWithoutLogin;
}

export interface MachineSent {
	/** `off`: this machine does not sync. `same`: the remote has it. `busy`: another process is at it. `held`: it did not go out. */
	outcome: 'off' | 'same' | 'busy' | 'sent' | 'held';
	/** Why it did not, in words and for a program. */
	reason?: string;
	/** What a person does about it, where the reason does not say so. */
	wayOut?: string;
	trouble?: Trouble;
}

/** How often a send starts again because the remote had another commit than the one known here. */
const ROUNDS = 3;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function machineLock(home: string, waitMs: number) {
	for (const end = Date.now() + waitMs; ; await pause(100)) {
		const lock = tryFileLock(machineLockPath(home));
		if (lock || Date.now() >= end) return lock;
	}
}

/** How much newer the last sync has to be than the one that the others know, to be news of its own. A machine that nobody works on syncs every few minutes, and without this it would look closed from the day of its last work; a push for each sync would say nothing more. */
const SYNCED_MS = 30 * 60_000;

/** Whether what the others know of the mark, the work and about the time of the last sync is still so. */
const isSame = (known: MachineState, now: MachineState): boolean => known.prompt === now.prompt && isDeepStrictEqual(known.sessions, now.sessions) && !isLater(known.synced, now.synced);

const isLater = (known: string | undefined, now: string | undefined): boolean => now !== undefined && (known === undefined || Date.parse(now) - Date.parse(known) >= SYNCED_MS);

/** Sends what this machine says of itself when the remote has something else. It throws only on a fault of kalfa's own. */
export async function sendMachine(env: NodeJS.ProcessEnv, options: MachineSend): Promise<MachineSent> {
	const home = syncTarget(env) && twoHomes(env)?.shared;
	if (!home || !commitOf(homeGit(home), 'HEAD')) return { outcome: 'off' };
	const deadline = options.limitMs === undefined ? Infinity : Date.now() + options.limitMs;
	openPromptNote(home);
	const free = await machineLock(home, 0);
	const lock = free ?? (await machineLock(home, options.waitMs ?? 0));
	if (!lock) return { outcome: 'busy' };
	try {
		let sent = await new MachineRun(env, home, deadline, options).run();
		// A long send can outlast the wait of the turns that ended meanwhile: each left its mark, and their work goes out here.
		for (let round = 1; round < ROUNDS && sent.outcome === 'sent' && hasTurns(home) && timeLeft(deadline) > PUSH_MS; round++) sent = await new MachineRun(env, home, deadline, options).run();
		noteOwnRef(home, sent.trouble && { trouble: sent.trouble, reason: sent.reason!, wayOut: sent.wayOut });
		return sent;
	} catch (error) {
		// The time went to the send before this one, and that says nothing of the remote.
		if (error instanceof Late && !free) return { outcome: 'busy' };
		const isOwn = !(error instanceof KalfaError);
		const held = { trouble: troubleOf(error), reason: isOwn ? `a fault of kalfa itself: ${(error as Error).message}` : error.message };
		noteOwnRef(home, held);
		if (isOwn) throw error;
		return { outcome: 'held', ...held };
	} finally {
		lock.release();
	}
}

/** How long the code may take beyond the rest, in which a bundle of the largest size gets through a slow line. Nobody waits for it. */
const CODE_MS = 15 * 60_000;
/** Code of more bytes than this goes out after the state, so the mark of the machine in use does not wait for it. */
const LARGE = 1024 * 1024;

/** What is to be on the remote where it differs from what is there. */
function changesTo(wanted: Refs, known: Refs): RefChange[] {
	return [...new Set([...known.keys(), ...wanted.keys()])].filter((ref) => known.get(ref) !== wanted.get(ref)).map((ref) => ({ ref, known: known.get(ref), commit: wanted.get(ref) }));
}

/** The entries that have a value: the state names nothing that is not known. */
const optional = <T extends object>(entries: T): T => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined)) as T;

/** One send, by the process that has the lock. */
class MachineRun {
	private readonly env: NodeJS.ProcessEnv;
	private readonly home: string;
	private readonly deadline: Deadline;
	private readonly options: MachineSend;
	private readonly target: SyncTarget;
	private readonly git: Git;
	private readonly remote: RemoteHome;
	private readonly name: string;
	private readonly own: OwnRef;
	private readonly refs: SentRefs;
	/** What the remote has under this name, as far as it is known here. */
	private known: Refs;

	constructor(env: NodeJS.ProcessEnv, home: string, deadline: Deadline, options: MachineSend) {
		this.env = env;
		this.home = home;
		this.deadline = deadline;
		this.options = options;
		this.target = syncTarget(env)!;
		this.git = homeGit(home);
		this.remote = new RemoteHome(home, this.target, knownHostsPath(home), deadline);
		this.name = machineName(env).name;
		this.own = ownRef(home);
		this.refs = new SentRefs(home, this.name);
		this.known = this.refs.sent();
	}

	async run(): Promise<MachineSent> {
		const { hostOf, fetch, ask, all } = this.options;
		if (fetch) await this.remote.fetchMachines();
		try {
			const checkouts = await lookAtCheckouts(this.home, this.env, knownMachines(this.git).filter(({ name }) => name !== this.name), { all, until: this.deadline });
			const state: MachineState = { schema: 1, machine: this.name, id: this.own.id, ...optional({ synced: readState(this.home).synced, prompt: lastPrompt(this.home), sessions: sessionsInWork(this.env, hostOf) }) };
			const bundles = this.refs.bundlesTree(checkouts);
			const code = this.refs.codeCommits(checkouts);
			const isStateNew = this.isStateNew(state);
			if (!isStateNew && !this.isCodeNew(bundles, code)) return { outcome: 'same' };
			const open = await provePrivate(this.home, this.target.remote, { ask, deadline: this.deadline });
			if (open) return { outcome: 'held', reason: open.reason, trouble: open.trouble };
			return await this.sendBoth(state, bundles, code, isStateNew);
		} finally {
			this.refs.clean();
		}
	}

	/** Whether the others do not have this state yet, or something was wrong with the last send. */
	private isStateNew(state: MachineState): boolean {
		const before = this.known.get(this.refs.machineRef);
		const said = before && this.refs.read(before).state;
		return !said || !isSame(said, state) || !this.isOwnThere() || !!this.options.branchSent || !!this.own.fault;
	}

	/** What the last fetch found under this name; none when there was nothing. */
	private there(): OtherMachine | undefined {
		const commit = commitOf(this.git, `${KNOWN_MACHINES}${this.name}`);
		return commit ? readMachine(this.git, this.name, commit, '') : undefined;
	}

	private isOwnThere(): boolean {
		const there = this.there();
		return !there || there.state?.id === this.own.id;
	}

	private isCodeNew(bundles: string | undefined, code: Refs): boolean {
		const before = this.known.get(this.refs.machineRef);
		return !before || this.refs.bundlesOf(before) !== bundles || changesTo(code, this.codeOf(this.known)).length > 0;
	}

	private codeOf(refs: Refs): Refs {
		return new Map([...refs].filter(([ref]) => ref !== this.refs.machineRef));
	}

	private async sendBoth(state: MachineState, bundles: string | undefined, code: Refs, isStateNew: boolean): Promise<MachineSent> {
		const { machineRef } = this.refs;
		const isLarge = this.refs.sizeOf(changesTo(code, this.known).flatMap(({ ref }) => code.get(ref) ?? [])) > LARGE;
		if (isLarge && isStateNew) {
			const before = this.known.get(machineRef);
			const alone = this.refs.stateCommit(state, before && this.refs.bundlesOf(before));
			const first = await this.send((known) => new Map([...known, [machineRef, alone]]), this.deadline);
			if (first.outcome !== 'sent') return first;
		}
		const wanted = new Map([...code, [machineRef, this.refs.stateCommit(state, bundles)]]);
		return this.send(() => wanted, isLarge ? Math.max(this.deadline, Date.now() + (this.options.codeMs ?? CODE_MS)) : this.deadline);
	}

	/** Brings the remote to what `wanted` makes of the refs it has. */
	private async send(wanted: (known: Refs) => Refs, until: Deadline): Promise<MachineSent> {
		const from = new RemoteHome(this.refs.dir, this.target, knownHostsPath(this.home), until);
		for (let round = 0; round < ROUNDS; round++) {
			const next = wanted(this.known);
			if ((await from.replace(changesTo(next, this.known))) === 'sent') {
				this.known = next;
				this.refs.note(next);
				return { outcome: 'sent' };
			}
			// The answer to an earlier send was lost, someone took the refs away, or another machine has this name.
			await this.remote.fetchMachines();
			if (!this.isOwnThere()) return { outcome: 'held', reason: twinLine(this.there()!), wayOut: twinHelp(this.name), trouble: { kind: 'name' } };
			this.known = await this.remote.refsOf(this.name);
		}
		return { outcome: 'held', reason: 'the remote moved during each try; the next one goes on', trouble: { kind: 'offline' } };
	}
}

/**
 * Takes the ref of a machine that is gone, or has another name now, off the
 * remote. A machine that is still there sends its own again with its next
 * prompt. Refused for what this machine says of itself.
 */
export async function forgetMachine(env: NodeJS.ProcessEnv, name: string, limitMs: number): Promise<void> {
	const target = syncTarget(env);
	const home = target && twoHomes(env)?.shared;
	if (!home) throw new KalfaError('this machine does not sync, so it knows no other one');
	const git = homeGit(home);
	const remote = new RemoteHome(home, target, knownHostsPath(home), Date.now() + limitMs);
	await remote.fetchMachines();
	const ref = `${KNOWN_MACHINES}${name}`;
	const commit = commitOf(git, ref);
	const there = await remote.refsOf(name);
	if (!commit && !there.size) throw new KalfaError(`the remote knows no machine ${name}`);
	if (commit && readMachine(git, name, commit, '').state?.id === ownRef(home).id) throw new KalfaError(`${name} is what this machine says of itself`);
	if ((await remote.replace([...there].map(([gone, known]) => ({ ref: gone, known })))) === 'moved') throw new KalfaError(`${name} sent something new at this moment, so it is there; nothing was removed`);
	git.run(['update-ref', '-d', ref]);
}
