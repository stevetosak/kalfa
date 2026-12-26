// One sync of the Shared home with its remote (ADR 0004): what was changed by
// hand is committed, the remote's commits are merged beside the live files and
// checked, the live files move to the result under the home's lock, and what the
// remote has not yet is pushed. It is one function that gives back what happened
// as data; the commands and the events that call it say it in words.
import { chmodSync, closeSync, existsSync, openSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { machineName } from '../../src/core/machine-name.ts';
import { commitHandEdits, type HomeProblem, problemsIn } from '../../src/core/memory/home.ts';
import { LOCK_WAIT_MS, tryFileLock } from '../../src/core/memory/home-lock.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import type { Git } from './git-run.ts';
import { changesBetween, commitOf, commitsBeyond, contains, homeGit, moveLiveFiles } from './home-git.ts';
import { type Deadline, timeLeft } from './limited-git.ts';
import type { Fault } from './home-files.ts';
import { clearMerge, faultsIn, finishMerge, mergeCommits, newerAt } from './merge.ts';
import { type Held, putJoined, scanOutgoing, secretsFound } from './outgoing.ts';
import { type AskWithoutLogin, provePrivate } from './private-remote.ts';
import { Late, REMOTE_REF, RemoteHome } from './remote-home.ts';
import { type SyncTarget, syncTarget } from './settings.ts';
import { exportDir, knownHostsPath, lockPath, mergeDir, noteState, readState, readStop, type Stop, type SyncState } from './sync-folder.ts';
import { blocksAt, foundOf, type Step, type Trouble, troubleOf } from './trouble.ts';

/** A merge that a person repaired, and a bundle that was imported: each is merged into the home like what a fetch brings. */
const REPAIRED_REF = 'refs/kalfa/repaired';
const IMPORTED_REF = 'refs/kalfa/imported';

export interface SyncOptions {
	/** How long it may take as a whole; no limit when nobody waits for it. */
	limitMs?: number;
	/** Not again when the last try is less than this ago; one that is at work is waited for until it has taken in what the remote had. */
	gapMs?: number;
	/** Ask the remote only when it lacks something that is here, or when the last try did not come to its end. */
	ifNeeded?: boolean;
	/** How long to wait for another sync; without it, that one has the work. */
	waitMs?: number;
	/** Whether to push what the remote has not yet (default true). */
	send?: boolean;
	/** Finish what waited for a person: a merge that was repaired, and commits with a secret that is out of the files now (outgoing.ts). Only a person's own command does. */
	finish?: boolean;
	/** Only what is on this machine already: a repaired merge and an imported bundle. It needs no remote. */
	offline?: boolean;
	ask?: AskWithoutLogin;
}

export interface SyncResult {
	/**
	 * `off`: this machine does not sync. `recent`: the last try is too new.
	 * `idle`: the remote has all that is here, and that was to be enough.
	 * `busy`: another sync has the work. `synced`: all that was asked is done.
	 * `failed`: the remote could not be reached or did not take it; the next
	 * sync tries again. `refused`: something has to be put right first.
	 * `stopped`: a merge waits for a person.
	 */
	outcome: 'off' | 'recent' | 'idle' | 'busy' | 'synced' | 'failed' | 'refused' | 'stopped';
	/** What stands in the way, when something does. */
	reason?: string;
	/** What a person does about it, where the reason does not say so. */
	wayOut?: string;
	/** What kind of thing it is, for a program. */
	trouble?: Trouble;
	/** How many commits this sync made into one, since the secret scan found something in them. */
	joined?: number;
	/** The paths in the home that this sync changed, also when it did not come to its end. */
	changed: string[];
	/** The commits it pushed. */
	sent: number;
	/** The commits the remote has not yet, as git knows it. */
	waiting: number;
	/** When a sync last came to its end. */
	lastSynced?: string;
	/** On `stopped`: the files, and the worktree they are to be joined in. */
	stop?: Stop & { dir: string };
}

/** Ends a sync before its end. */
export class Halt extends Error {
	readonly outcome: 'failed' | 'refused' | 'stopped';
	readonly trouble: Trouble;
	readonly stop?: Stop;
	readonly wayOut?: string;
	constructor(outcome: 'failed' | 'refused' | 'stopped', trouble: Trouble, reason: string, { stop, wayOut }: { stop?: Stop; wayOut?: string } = {}) {
		super(reason);
		this.outcome = outcome;
		this.trouble = trouble;
		this.stop = stop;
		this.wayOut = wayOut;
	}
}

/** How often a sync starts again because the home or the remote moved meanwhile. */
const ROUNDS = 4;
/** How long a command that a person typed waits for a sync in the background. */
export const OTHER_SYNC_MS = 15_000;

/** What a machine is told whose sync is set up and whose Shared home is not there. */
export const NO_HOME = 'this machine has no Shared home yet: kalfa sync init makes it';

/** How many commits of the home the remote has not yet. */
export function waitingCommits(home: string): number {
	const git = homeGit(home);
	return commitOf(git, 'HEAD') ? commitsBeyond(git, 'HEAD', commitOf(git, REMOTE_REF)) : 0;
}

export const faultLines = (faults: readonly Fault[]): string => faults.map(({ path, why }) => `${path}: ${why}`).join('; ');

/** Syncs the Shared home of this machine. It throws only on a fault of kalfa's own. */
export async function syncHome(env: NodeJS.ProcessEnv, options: SyncOptions = {}): Promise<SyncResult> {
	const deadline = options.limitMs === undefined ? Infinity : Date.now() + options.limitMs;
	let home: string | undefined;
	let target: SyncTarget | undefined;
	try {
		target = syncTarget(env);
		home = target || options.offline ? twoHomes(env)?.shared : undefined;
	} catch (error) {
		return { outcome: 'refused', trouble: { kind: 'settings' }, reason: kalfaReason(error), changed: [], sent: 0, waiting: 0 };
	}
	if (!home) return { outcome: 'off', changed: [], sent: 0, waiting: 0 };
	const run = new SyncRun(env, home, target, options, deadline);
	const result = await run.underLock();
	return { ...result, ...(run.joined && { joined: run.joined }), changed: [...run.changed].sort(), sent: run.sent, waiting: countOrNone(home), lastSynced: readState(home).synced };
}

/** What a KalfaError says; any other error is kalfa's own fault. */
function kalfaReason(error: unknown): string {
	if (error instanceof KalfaError) return error.message;
	throw error;
}

function countOrNone(home: string): number {
	try {
		return waitingCommits(home);
	} catch {
		return 0;
	}
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The lock of the sync, after at most `waitMs`; none when `enough` says that the one at work has done what it was for. */
export async function syncLock(home: string, waitMs = 0, enough: () => boolean = () => false): Promise<{ release(): void } | undefined> {
	for (const end = Date.now() + waitMs; ; await pause(100)) {
		const lock = tryFileLock(lockPath(home));
		if (lock || Date.now() >= end || enough()) return lock;
	}
}

/** The Shared home with a commit; refused on a machine that has none. */
function homeHere(env: NodeJS.ProcessEnv): string {
	const home = twoHomes(env)?.shared;
	if (!home || !existsSync(join(home, '.git'))) throw new KalfaError('this machine has no Shared home: kalfa sync init starts one, or takes the one of the remote');
	return home;
}

/** Runs `work` as the only sync. */
async function alone<T>(home: string, work: () => T): Promise<T> {
	const lock = await syncLock(home, OTHER_SYNC_MS);
	if (!lock) throw new KalfaError('another sync is at work; try again when it is done');
	try {
		return work();
	} finally {
		lock.release();
	}
}

/** Writes the Shared home with its history into a new file, as a git bundle that only this user can read. The file leaves the machine, so what the remote has not yet is scanned as before a push. */
export async function exportHome(env: NodeJS.ProcessEnv, file: string): Promise<void> {
	const home = homeHere(env);
	commitHandEdits(home);
	const git = homeGit(home);
	const head = commitOf(git, 'HEAD')!;
	const held = await scanOutgoing(git, home, head, commitOf(git, REMOTE_REF));
	if (held) throw new KalfaError(`${secretsFound(held.findings, 'nothing was written')}. ${held.wayOut}`);
	// git would replace a file that is there, and make a new one for everyone to read.
	closeSync(openSync(file, 'wx', 0o600));
	const { ok, said } = bundleOf(git, exportDir(home), head, file);
	if (ok) return chmodSync(file, 0o600);
	rmSync(file, { force: true });
	throw new KalfaError(`git made no bundle: ${said}`);
}

/** Bundles the commit `head` under the name HEAD, through a worktree `dir` that stays at it: the home can have gone on to a commit that nobody has scanned. */
function bundleOf(git: Git, dir: string, head: string, file: string): { ok: boolean; said: string } {
	const clear = () => {
		rmSync(dir, { recursive: true, force: true });
		git.run(['worktree', 'prune']);
	};
	clear();
	git.run(['worktree', 'add', '--quiet', '--detach', '--no-checkout', dir, head]);
	try {
		return homeGit(dir).attempt(['bundle', 'create', '--quiet', file, 'HEAD']);
	} finally {
		clear();
	}
}

/** Brings the commits of a bundle in, for the next sync to merge like those of a fetch. */
export async function importBundle(env: NodeJS.ProcessEnv, file: string): Promise<void> {
	const home = homeHere(env);
	await alone(home, () => {
		if (readStop(home)) throw new KalfaError('a merge waits for a person already; finish it first (kalfa sync now)');
		const git = homeGit(home);
		const { ok, said } = git.attempt(['fetch', '--quiet', '--no-tags', '--no-auto-gc', file, 'HEAD']);
		if (!ok) throw new KalfaError(`${file} is no bundle of a Shared home: ${said}`);
		const commit = commitOf(git, 'FETCH_HEAD')!;
		if (!git.ok(['merge-base', 'HEAD', commit])) throw new KalfaError(`the Shared home in ${file} has no beginning in common with the one on this machine, so nothing joins the two`);
		const newer = newerAt(git, commit, 'in the bundle');
		if (newer) throw new KalfaError(newer);
		git.run(['update-ref', IMPORTED_REF, commit]);
	});
}

/** Takes back a repair that was begun, or a bundle that could not be merged; the next sync merges again from the start. False when there is none. */
export async function dropRepair(env: NodeJS.ProcessEnv): Promise<boolean> {
	const home = twoHomes(env)?.shared;
	if (!home || !readStop(home)) return false;
	return alone(home, () => {
		clearMerge(home);
		for (const ref of [REPAIRED_REF, IMPORTED_REF]) homeGit(home).run(['update-ref', '-d', ref]);
		return true;
	});
}

type Outcome = Pick<SyncResult, 'outcome' | 'reason' | 'wayOut' | 'trouble' | 'stop'>;

/** What a problem of the home here is to a sync. */
const HOME_TROUBLE = { conflict: 'merge', newer: 'old-kalfa', unreadable: 'file' } as const satisfies Record<HomeProblem['kind'], Trouble['kind']>;

class SyncRun {
	readonly changed = new Set<string>();
	sent = 0;
	joined = 0;
	/** The last commit that the secret scan had nothing to say of, with those before it that the remote has not. */
	private clean?: string;
	/** How far it is. Once the home has all of the remote, what goes wrong is the push. */
	private step: Step = 'home';
	/** Whether another sync had the lock first, so this one has less time than its limit says. */
	private hasWaited = false;
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly target?: SyncTarget;
	readonly options: SyncOptions;
	readonly deadline: Deadline;
	readonly git: Git;
	readonly remote?: RemoteHome;

	constructor(env: NodeJS.ProcessEnv, home: string, target: SyncTarget | undefined, options: SyncOptions, deadline: Deadline) {
		this.env = env;
		this.home = home;
		if (!options.offline) this.target = target;
		this.options = options;
		this.deadline = deadline;
		this.git = homeGit(home);
		if (this.target) this.remote = new RemoteHome(home, this.target, knownHostsPath(home), deadline);
	}

	/** A try within the window, unless a merge waits: that is told each time. `taken`: it also had all of the remote here. */
	private recent(taken: boolean): boolean {
		const state = readState(this.home);
		if (!state.tried || Math.abs(Date.now() - Date.parse(state.tried)) >= (this.options.gapMs ?? 0) || readStop(this.home)) return false;
		return !taken || (state.taken !== undefined && state.taken >= state.tried);
	}

	async underLock(): Promise<Outcome> {
		const { waitMs, send = true } = this.options;
		if (this.recent(true)) return { outcome: 'recent' };
		for (let round = 1; ; round++) {
			const free = await syncLock(this.home);
			this.hasWaited ||= !free;
			const lock = free ?? (await syncLock(this.home, waitMs, () => round === 1 && this.recent(true)));
			if (!lock) return { outcome: this.recent(true) ? 'recent' : 'busy' };
			let result: Outcome;
			try {
				if (round === 1 && this.recent(false)) return { outcome: 'recent' };
				result = await this.once();
			} finally {
				lock.release();
			}
			// A turn that ended while this sync had the lock left its commit to it.
			if (result.outcome !== 'synced' || !this.remote || !send || round === ROUNDS || !waitingCommits(this.home)) return result;
		}
	}

	private async once(): Promise<Outcome> {
		const note = (change: Partial<SyncState>) => this.remote && noteState(this.home, change);
		const { tried, blocks = {} } = readState(this.home);
		try {
			if ((await this.steps()) === 'idle') {
				if (blocks.home) note({ blocks: blocksAt('take', blocks, undefined) });
				return { outcome: 'idle' };
			}
			const isSent = this.options.send !== false;
			note({ synced: new Date().toISOString(), fault: undefined, passing: undefined, ...(isSent && { unsent: undefined, wayOut: undefined }), blocks: isSent ? undefined : blocksAt('send', blocks, undefined) });
			return { outcome: 'synced' };
		} catch (error) {
			// The time went to the sync before this one, and that says nothing of the remote.
			if (error instanceof Late && this.hasWaited) {
				note({ tried });
				return { outcome: 'busy' };
			}
			const stop = error instanceof Halt ? error.stop : undefined;
			const wayOut = error instanceof Halt ? error.wayOut : undefined;
			const reason = this.reasonOf(error);
			const { block, passing } = stop ? {} : foundOf(troubleOf(error), { reason, wayOut }, Object.values(blocks));
			const why = stop ? undefined : reason;
			note({ blocks: blocksAt(this.step, blocks, block), passing, ...(this.step === 'send' ? { fault: undefined, unsent: why, wayOut } : { fault: why }) });
			return this.halted(error);
		}
	}

	private reasonOf(error: unknown): string {
		if (error instanceof Late) return `the remote did not answer within ${this.options.limitMs! / 1000} s`;
		return error instanceof Halt || error instanceof KalfaError ? error.message : `a fault of kalfa itself: ${(error as Error).message}`;
	}

	private halted(error: unknown): Outcome {
		const why = { reason: this.reasonOf(error), trouble: troubleOf(error) };
		if (error instanceof Halt) return { outcome: error.outcome, ...why, ...(error.wayOut && { wayOut: error.wayOut }), ...(error.stop && { stop: { ...error.stop, dir: mergeDir(this.home) } }) };
		if (error instanceof KalfaError) return { outcome: 'failed', ...why };
		throw error;
	}

	/** Whether the remote lacks something that is here, or a sync before this one did not come to its end. */
	private isNeeded(): boolean {
		const { tried, synced } = readState(this.home);
		return !synced || (tried !== undefined && tried > synced) || waitingCommits(this.home) > 0;
	}

	private async steps(): Promise<'done' | 'idle'> {
		this.step = 'home';
		if (!commitOf(this.git, 'HEAD')) throw new Halt('refused', { kind: 'settings' }, NO_HOME);
		this.repaired();
		const [problem] = problemsIn(this.home);
		if (problem) throw new Halt('refused', { kind: HOME_TROUBLE[problem.kind], files: problem.files }, problem.text);
		commitHandEdits(this.home, this.lockWait());
		for (const ref of [REPAIRED_REF, IMPORTED_REF]) {
			this.take(ref);
			if (commitOf(this.git, ref)) this.git.run(['update-ref', '-d', ref]);
		}
		// Before the remote is asked: an export needs it where no remote answers.
		if (this.options.finish) await this.join();
		if (!this.remote || !this.target) return 'done';
		if (this.options.ifNeeded && !this.isNeeded()) return 'idle';
		noteState(this.home, { tried: new Date().toISOString() });
		for (let round = 0; round < ROUNDS; round++) {
			this.step = 'take';
			const first = !(await this.remote.fetch());
			this.take(REMOTE_REF);
			noteState(this.home, { taken: new Date().toISOString() });
			this.step = 'send';
			if (this.options.send === false) return 'done';
			if ((await this.push(this.remote, this.target, first)) === 'sent') return 'done';
		}
		throw new Halt('failed', { kind: 'offline' }, 'the remote moved during each try; the next sync goes on');
	}

	/** A merge that waits for a person: it stays, or its repair becomes a commit to merge. What a killed sync left goes. */
	private repaired(): void {
		const stop = readStop(this.home);
		if (!stop) return clearMerge(this.home);
		const finished = this.options.finish ? finishMerge(this.home, stop) : { stop };
		if (finished === 'gone') return;
		if ('stop' in finished) throw stopped(finished.stop);
		this.git.run(['update-ref', REPAIRED_REF, finished.commit]);
	}

	/** How long a change of the live files may wait for the home's lock. */
	private lockWait(): number {
		const left = timeLeft(this.deadline);
		if (left <= 0) throw new Late();
		return Math.min(LOCK_WAIT_MS, left);
	}

	/** Merges the commit at `ref` into the home, again when the home moved meanwhile. */
	private take(ref: string): void {
		const theirs = commitOf(this.git, ref);
		if (!theirs) return;
		for (let round = 0; round < ROUNDS; round++) {
			const ours = commitOf(this.git, 'HEAD')!;
			if (contains(this.git, ours, theirs)) return;
			this.lockWait();
			this.refuseNewer(theirs);
			const merged = mergeCommits(this.home, ours, theirs, `merge on ${machineName(this.env).name}`, new Date());
			if ('stop' in merged) throw stopped(merged.stop);
			if ('own' in merged) throw this.ownFault(merged.own);
			const paths = changesBetween(this.git, ours, merged.commit).map(({ path }) => path);
			if (moveLiveFiles(this.home, this.git, ours, merged.commit, this.lockWait())) {
				for (const path of paths) this.changed.add(path);
				return;
			}
		}
		throw new Halt('failed', { kind: 'moment' }, 'the Shared home was written to during each try; the next sync goes on');
	}

	/** A home in a newer format is not for this kalfa; it stays where it is. */
	private refuseNewer(commit: string): void {
		const problem = newerAt(this.git, commit);
		if (problem) throw new Halt('refused', { kind: 'old-kalfa' }, problem);
	}

	private ownFault(faults: readonly Fault[]): Halt {
		return new Halt('refused', { kind: 'file', files: faults.map(({ path }) => path) }, `a file in ${this.home} cannot be read, so it is not sent: ${faultLines(faults)}; put it right there`);
	}

	/** Sends what the remote has not yet; `moved` when it has something new itself. `first`: it has no branch yet. */
	private async push(remote: RemoteHome, target: SyncTarget, first: boolean): Promise<'sent' | 'moved'> {
		const head = commitOf(this.git, 'HEAD')!;
		const known = commitOf(this.git, REMOTE_REF);
		if (known === head) return 'sent';
		const faults = faultsIn(this.git, head, changesBetween(this.git, known, head));
		if (faults.length) throw this.ownFault(faults);
		const open = await provePrivate(this.home, target.remote, { first, ask: this.options.ask, deadline: this.deadline });
		if (open) throw new Halt(open.outcome, open.trouble, open.reason);
		const held = await this.scan(head, known);
		if (held) throw new Halt('refused', { kind: 'secret', files: held.findings.flatMap(({ path }) => path ?? []) }, secretsFound(held.findings), { wayOut: held.wayOut });
		const commits = commitsBeyond(this.git, head, known);
		const pushed = await remote.push(head);
		if (pushed === 'sent') this.sent += commits;
		return pushed;
	}

	/** What the secret scan says of the commits that `known` has not, each time of the whole history for a remote without a branch. */
	private async scan(head: string, known: string | undefined): Promise<Held | undefined> {
		if (known && head === this.clean) return undefined;
		const held = await scanOutgoing(this.git, this.home, head, known);
		if (!held) this.clean = head;
		return held;
	}

	/** Makes the commits that wait into one from the first with a secret on, when the files have none any more. What is still in a file stops the push, not this. */
	private async join(): Promise<void> {
		const known = commitOf(this.git, REMOTE_REF);
		for (let round = 0; round < ROUNDS; round++) {
			const head = commitOf(this.git, 'HEAD')!;
			if (head === known) return;
			const joined = (await this.scan(head, known))?.joined;
			if (!joined) return;
			if (!putJoined(this.git, this.home, head, joined.commit, this.lockWait())) continue;
			// The push scans what came of it once more.
			this.joined = joined.commits;
			return;
		}
		throw new Halt('failed', { kind: 'moment' }, 'the Shared home was written to during each try; run it again');
	}
}

export const stopWords = ({ files }: Stop): string => `a merge waits for a person: ${files.map(({ path, why }) => `${path} (${why})`).join('; ')}`;

const stopped = (stop: Stop): Halt => new Halt('stopped', { kind: 'merge' }, stopWords(stop), { stop });
