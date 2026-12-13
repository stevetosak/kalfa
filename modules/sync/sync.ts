// One sync of the Shared home with its remote (ADR 0004): what was changed by
// hand is committed, the remote's commits are merged beside the live files and
// checked, the live files move to the result under the home's lock, and what the
// remote has not yet is pushed. It is one function that gives back what happened
// as data; the commands and the events that call it say it in words.
import { KalfaError } from '../../src/core/errors.ts';
import { machineName } from '../../src/core/machine-name.ts';
import { commitHandEdits, homeProblems } from '../../src/core/memory/home.ts';
import { newerFormat, parseFormat } from '../../src/core/memory/home-format.ts';
import { LOCK_WAIT_MS, tryFileLock } from '../../src/core/memory/home-lock.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import type { Git } from './git-run.ts';
import { ALONE, changesBetween, commitOf, commitsBeyond, contains, homeGit, moveLiveFiles } from './home-git.ts';
import { type Deadline, gitUntil, type RemoteRun, timeLeft } from './limited-git.ts';
import { clearMerge, type Fault, faultsIn, finishMerge, mergeCommits } from './merge.ts';
import { askWithoutLogin, type AskWithoutLogin } from './private-remote.ts';
import { remoteFault, sshCommand } from './remote.ts';
import { scanCommits } from './scan-commits.ts';
import { scanForSecrets, type SecretFinding } from './secret-scan.ts';
import { type SyncTarget, syncTarget } from './settings.ts';
import { knownHostsPath, lockPath, mergeDir, noteState, readState, readStop, type Stop } from './sync-folder.ts';

/** The branch that every machine shares. It is not a name that a rule protects. */
export const BRANCH = 'memory';
/** The remote's branch as it was at the last fetch or push, so git can say what waits. */
export const REMOTE_REF = `refs/remotes/kalfa/${BRANCH}`;
/** A merge that a person repaired, and a bundle that was imported: each is merged into the home like what a fetch brings. */
const REPAIRED_REF = 'refs/kalfa/repaired';
export const IMPORTED_REF = 'refs/kalfa/imported';

export interface SyncOptions {
	/** How long it may take as a whole; no limit when nobody waits for it. */
	limitMs?: number;
	/** Not again when the last try is less than this ago. */
	gapMs?: number;
	/** How long to wait for another sync; without it, that one has the work. */
	waitMs?: number;
	/** Whether to push what the remote has not yet (default true). */
	send?: boolean;
	/** Look whether a merge that waited for a person is repaired, and finish it. Only a person's own command does. */
	finish?: boolean;
	ask?: AskWithoutLogin;
}

export interface SyncResult {
	/**
	 * `off`: this machine does not sync. `recent`: the last try is too new.
	 * `busy`: another sync has the work. `synced`: all that was asked is done.
	 * `failed`: the remote could not be reached or did not take it; the next
	 * sync tries again. `refused`: something has to be put right first.
	 * `stopped`: a merge waits for a person.
	 */
	outcome: 'off' | 'recent' | 'busy' | 'synced' | 'failed' | 'refused' | 'stopped';
	/** What stands in the way, when something does. */
	reason?: string;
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
	readonly stop?: Stop;
	constructor(outcome: 'failed' | 'refused' | 'stopped', reason: string, stop?: Stop) {
		super(reason);
		this.outcome = outcome;
		this.stop = stop;
	}
}

/** How often a sync starts again because the home or the remote moved meanwhile. */
const ROUNDS = 4;
/** How long a command that a person typed waits for a sync in the background. */
export const OTHER_SYNC_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The most a read without a login may take. */
const ASK_MS = 10_000;

/** How many commits of the home the remote has not yet. */
export function waitingCommits(home: string): number {
	const git = homeGit(home);
	return commitOf(git, 'HEAD') ? commitsBeyond(git, 'HEAD', commitOf(git, REMOTE_REF)) : 0;
}

export const faultLines = (faults: readonly Fault[]): string => faults.map(({ path, why }) => `${path}: ${why}`).join('; ');
export const findingLines = (findings: readonly SecretFinding[]): string => findings.map(({ file, line, rule }) => `${file}, line ${line} (${rule})`).join('; ');

/** Syncs the Shared home of this machine. It throws only on a fault of kalfa's own. */
export async function syncHome(env: NodeJS.ProcessEnv, options: SyncOptions = {}): Promise<SyncResult> {
	const deadline = options.limitMs === undefined ? Infinity : Date.now() + options.limitMs;
	let home: string | undefined;
	let target: SyncTarget | undefined;
	try {
		target = syncTarget(env);
		home = target && twoHomes(env)?.shared;
	} catch (error) {
		return { outcome: 'refused', reason: kalfaReason(error), changed: [], sent: 0, waiting: 0 };
	}
	if (!home || !target) return { outcome: 'off', changed: [], sent: 0, waiting: 0 };
	const run = new SyncRun(env, home, target, options, deadline);
	const result = await run.underLock();
	return { ...result, changed: [...run.changed].sort(), sent: run.sent, waiting: countOrNone(home), lastSynced: readState(home).synced };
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

/** The lock of the sync, after at most `waitMs`. */
export async function syncLock(home: string, waitMs = 0): Promise<{ release(): void } | undefined> {
	for (const end = Date.now() + waitMs; ; await pause(100)) {
		const lock = tryFileLock(lockPath(home));
		if (lock || Date.now() >= end) return lock;
	}
}

/** Takes back a repair that was begun, or a bundle that could not be merged; the next sync merges again from the start. False when there is none. */
export async function dropRepair(env: NodeJS.ProcessEnv): Promise<boolean> {
	const home = twoHomes(env)?.shared;
	if (!home || !readStop(home)) return false;
	const lock = await syncLock(home, OTHER_SYNC_MS);
	if (!lock) throw new KalfaError('another sync is at work; try again when it is done');
	try {
		clearMerge(home);
		for (const ref of [REPAIRED_REF, IMPORTED_REF]) homeGit(home).run(['update-ref', '-d', ref]);
		return true;
	} finally {
		lock.release();
	}
}

type Outcome = Pick<SyncResult, 'outcome' | 'reason' | 'stop'>;

class SyncRun {
	readonly changed = new Set<string>();
	sent = 0;
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly target: SyncTarget;
	readonly options: SyncOptions;
	readonly deadline: Deadline;
	readonly git: Git;

	constructor(env: NodeJS.ProcessEnv, home: string, target: SyncTarget, options: SyncOptions, deadline: Deadline) {
		this.env = env;
		this.home = home;
		this.target = target;
		this.options = options;
		this.deadline = deadline;
		this.git = homeGit(home);
	}

	async underLock(): Promise<Outcome> {
		const { gapMs = 0, waitMs, send = true } = this.options;
		const tried = readState(this.home).tried;
		if (tried && Math.abs(Date.now() - Date.parse(tried)) < gapMs && !readStop(this.home)) return { outcome: 'recent' };
		for (let round = 1; ; round++) {
			const lock = await syncLock(this.home, waitMs);
			if (!lock) return { outcome: 'busy' };
			let result: Outcome;
			try {
				result = await this.once();
			} finally {
				lock.release();
			}
			// A turn that ended while this sync had the lock left its commit to it.
			if (result.outcome !== 'synced' || !send || round === ROUNDS || !waitingCommits(this.home)) return result;
		}
	}

	private async once(): Promise<Outcome> {
		try {
			await this.steps();
			noteState(this.home, { synced: new Date().toISOString() });
			return { outcome: 'synced' };
		} catch (error) {
			if (error instanceof Halt) return { outcome: error.outcome, reason: error.message, ...(error.stop && { stop: { ...error.stop, dir: mergeDir(this.home) } }) };
			return { outcome: 'failed', reason: kalfaReason(error) };
		}
	}

	private async steps(): Promise<void> {
		if (!commitOf(this.git, 'HEAD')) throw new Halt('refused', 'this machine has no Shared home yet: kalfa sync init makes it');
		this.repaired();
		const [problem] = homeProblems(this.home);
		if (problem) throw new Halt('refused', problem);
		commitHandEdits(this.home, this.lockWait());
		for (const ref of [REPAIRED_REF, IMPORTED_REF]) {
			this.take(ref);
			if (commitOf(this.git, ref)) this.git.run(['update-ref', '-d', ref]);
		}
		noteState(this.home, { tried: new Date().toISOString() });
		for (let round = 0; round < ROUNDS; round++) {
			const first = !(await this.fetch());
			this.take(REMOTE_REF);
			if (this.options.send === false) return;
			if ((await this.push(first)) === 'sent') return;
		}
		throw new Halt('failed', 'the remote moved during each try; the next sync goes on');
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
		if (left <= 0) throw this.late();
		return Math.min(LOCK_WAIT_MS, left);
	}

	private late(): Halt {
		return new Halt('failed', `the remote did not answer within ${this.options.limitMs! / 1000} s`);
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
		throw new Halt('failed', 'the Shared home was written to during each try; the next sync goes on');
	}

	/** A home in a newer format is not for this kalfa; it stays where it is. */
	private refuseNewer(commit: string): void {
		if (!this.git.ok(['cat-file', '-e', `${commit}:format.yaml`])) return;
		const problem = newerFormat(parseFormat(this.git.run(['cat-file', 'blob', `${commit}:format.yaml`]), 'format.yaml of the remote'));
		if (problem) throw new Halt('refused', `the Shared home on the remote: ${problem}`);
	}

	private ownFault(faults: readonly Fault[]): Halt {
		return new Halt('refused', `a file in ${this.home} cannot be read, so it is not sent: ${faultLines(faults)}; put it right there`);
	}

	/** git at the remote, with the key of the settings alone. */
	private async remote(args: readonly string[]): Promise<RemoteRun> {
		const { key } = this.target;
		const env = { ...ALONE, ...(key && { GIT_SSH_COMMAND: sshCommand(key, knownHostsPath(this.home)), GIT_SSH_VARIANT: 'ssh' }) };
		const run = await gitUntil(this.home, args, env, this.deadline);
		if (run.late) throw this.late();
		return run;
	}

	/** Reads the remote's branch into REMOTE_REF; false when it has none yet. */
	private async fetch(): Promise<boolean> {
		const run = await this.remote(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-auto-gc', this.target.remote.url, `refs/heads/${BRANCH}`]);
		if (run.code === 0) {
			this.git.run(['update-ref', REMOTE_REF, commitOf(this.git, 'FETCH_HEAD')!]);
			return true;
		}
		if (!/couldn't find remote ref/i.test(run.err)) throw new Halt('failed', remoteFault(run.err));
		this.git.run(['update-ref', '-d', REMOTE_REF]);
		return false;
	}

	/** Sends what the remote has not yet; `moved` when it has something new itself. `first`: it has no branch yet. */
	private async push(first: boolean): Promise<'sent' | 'moved'> {
		const head = commitOf(this.git, 'HEAD')!;
		const known = commitOf(this.git, REMOTE_REF);
		if (known === head) return 'sent';
		const faults = faultsIn(this.git, changesBetween(this.git, known, head));
		if (faults.length) throw this.ownFault(faults);
		await this.provePrivate(first);
		if (first) await this.scan(head);
		const commits = commitsBeyond(this.git, head, known);
		const run = await this.remote(['push', '--quiet', '--porcelain', '--no-verify', this.target.remote.url, `${head}:refs/heads/${BRANCH}`]);
		if (run.code === 0) {
			this.git.run(['update-ref', REMOTE_REF, head]);
			this.sent += commits;
			return 'sent';
		}
		const said = `${run.out}\n${run.err}`;
		if (/\[(?:remote )?rejected\].*(?:fetch first|non-fast-forward|cannot lock ref|failed to update ref|reference already exists|stale info)/.test(said)) return 'moved';
		throw new Halt('failed', remoteFault(said));
	}

	/**
	 * Nothing goes to a remote that did not refuse a read without a login: asked
	 * once a day, and again before the push that makes the branch. A host that
	 * does not answer proves nothing, but takes no earlier proof away.
	 */
	private async provePrivate(first: boolean): Promise<void> {
		const { web, url } = this.target.remote;
		if (!web) return;
		const proof = readState(this.home).private;
		const known = !first && proof?.remote === url;
		if (known && Date.now() - Date.parse(proof.at) < DAY_MS) return;
		const answer = await (this.options.ask ?? askWithoutLogin)(web, Math.min(ASK_MS, Math.max(1, timeLeft(this.deadline))));
		if (answer === 'refused') return noteState(this.home, { private: { remote: url, at: new Date().toISOString() } });
		if (answer === 'open') {
			noteState(this.home, { private: undefined });
			throw new Halt('refused', `${web} answers a read without a login, so it is not private, and nothing is sent: make it private`);
		}
		if (!known) throw new Halt('failed', `kalfa could not show that the remote is private, since ${web} gave no clear answer to a read without a login; nothing is sent before it does`);
	}

	/** The whole history, once, before the first commit of it leaves the machine. */
	private async scan(head: string): Promise<void> {
		const { findings } = await scanCommits(this.git, { tips: [head] }, scanForSecrets);
		if (findings.length) throw new Halt('refused', `the secret scan stops the first push: ${findingLines(findings)}`);
	}
}

const stopped = (stop: Stop): Halt => new Halt('stopped', `a merge waits for a person: ${stop.files.map(({ path, why }) => `${path} (${why})`).join('; ')}`, stop);
