// The remote's side of a Shared home: the one branch that every machine shares,
// a ref for each machine with what it says of itself (machines.ts), and one for
// each checkout whose unfinished code a machine sent. The first two are read into
// refs of this home with each fetch, and the code only when `kalfa sync pickup` asks
// for it. The remote is named by its URL in each command, so the home's own git
// settings hold nothing of it.
import { KalfaError } from '../../src/core/errors.ts';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Git } from './git-run.ts';
import { ALONE, homeGit } from './home-git.ts';
import { type Deadline, gitUntil, type RemoteRun } from './limited-git.ts';
import { remoteFault, sshCommand } from './remote.ts';
import { CODE, KNOWN_MACHINES, MACHINES } from './machines.ts';
import type { SyncTarget } from './settings.ts';

/** The branch that every machine shares. It is not a name that a rule protects. */
export const BRANCH = 'memory';
/** The remote's branch as it was at the last fetch or push, so git can say what waits. */
export const REMOTE_REF = `refs/remotes/kalfa/${BRANCH}`;

/** What a fetch asks for beside the branch; a machine that is gone there goes here too. */
const ALL_MACHINES = `+${MACHINES}*:${KNOWN_MACHINES}*`;
const FETCH = ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-auto-gc', '--prune'];

/** git's words for a push that did not fit what the remote has now. */
const MOVED = /\[(?:remote )?rejected\].*(?:fetch first|non-fast-forward|cannot lock ref|failed to update ref|reference already exists|stale info)/;

/** A ref of the remote that gets another commit: the one it has as far as it is known here, none when it has none, and the new one, none to take the ref away. */
export interface RefChange {
	ref: string;
	known?: string;
	commit?: string;
}

/** The remote did not answer in the time a sync has. */
export class Late extends KalfaError {
	constructor() {
		super('the remote did not answer in time');
	}
}

export class RemoteHome {
	readonly dir: string;
	readonly target: SyncTarget;
	/** The file of the hosts that were met. */
	readonly knownHosts: string;
	readonly deadline: Deadline;
	readonly git: Git;

	/** `dir`: the home its commits come into and go from. */
	constructor(dir: string, target: SyncTarget, knownHosts: string, deadline: Deadline = Infinity) {
		this.dir = dir;
		this.target = target;
		this.knownHosts = knownHosts;
		this.deadline = deadline;
		this.git = homeGit(dir);
	}

	/** git at the remote, with the key of the settings alone. */
	private async run(args: readonly string[]): Promise<RemoteRun> {
		const { key } = this.target;
		mkdirSync(dirname(this.knownHosts), { recursive: true });
		const env = { ...ALONE, ...(key && { GIT_SSH_COMMAND: sshCommand(key, this.knownHosts), GIT_SSH_VARIANT: 'ssh' }) };
		const run = await gitUntil(this.dir, args, env, this.deadline);
		if (run.late) throw new Late();
		return run;
	}

	/** The names of its branches. */
	async branches(): Promise<string[]> {
		const run = await this.run(['ls-remote', '--heads', this.target.remote.url]);
		if (run.code !== 0) throw new KalfaError(remoteFault(run.err));
		return run.out.split('\n').flatMap((line) => line.split('\trefs/heads/')[1] ?? []);
	}

	/** Reads the remote's branch into REMOTE_REF, and in the same connection what each machine says of itself; false when it has no branch yet. */
	async fetch(): Promise<boolean> {
		const run = await this.run([...FETCH, this.target.remote.url, `+refs/heads/${BRANCH}:${REMOTE_REF}`, ALL_MACHINES]);
		if (run.code === 0) return true;
		if (!/couldn't find remote ref/i.test(run.err)) throw new KalfaError(remoteFault(run.err));
		this.git.run(['update-ref', '-d', REMOTE_REF]);
		return false;
	}

	/** Reads what each machine says of itself, and leaves the branch. */
	async fetchMachines(): Promise<void> {
		const run = await this.run([...FETCH, this.target.remote.url, ALL_MACHINES]);
		if (run.code !== 0) throw new KalfaError(remoteFault(run.err));
	}

	private async pushRef(...args: string[]): Promise<'sent' | 'moved'> {
		const run = await this.run(['push', '--quiet', '--porcelain', '--no-verify', ...args]);
		if (run.code === 0) return 'sent';
		const said = `${run.out}\n${run.err}`;
		if (MOVED.test(said)) return 'moved';
		throw new KalfaError(remoteFault(said));
	}

	/** Sends the commit `head`; `moved` when the remote has something new itself. */
	async push(head: string): Promise<'sent' | 'moved'> {
		const pushed = await this.pushRef(this.target.remote.url, `${head}:refs/heads/${BRANCH}`);
		if (pushed === 'sent') this.git.run(['update-ref', REMOTE_REF, head]);
		return pushed;
	}

	/** Replaces refs, all of them or none; `moved` when the remote has another commit than the known one in one of them. */
	async replace(changes: readonly RefChange[]): Promise<'sent' | 'moved'> {
		// A push that names nothing would push what git thinks is meant.
		if (!changes.length) return 'sent';
		const leases = changes.map(({ ref, known = '' }) => `--force-with-lease=${ref}:${known}`);
		return this.pushRef(...(changes.length > 1 ? ['--atomic'] : []), ...leases, this.target.remote.url, ...changes.map(({ ref, commit = '' }) => `${commit}:${ref}`));
	}

	/** The refs of the machine `name` on the remote with the commit of each: what it says of itself, and its code. */
	async refsOf(name: string): Promise<Map<string, string>> {
		const run = await this.run(['ls-remote', this.target.remote.url, `${MACHINES}${name}`, `${CODE}${name}/*`]);
		if (run.code !== 0) throw new KalfaError(remoteFault(run.err));
		return new Map(run.out.split('\n').filter(Boolean).map((line) => line.split('\t').reverse() as [string, string]));
	}

	/** Reads what a machine says of itself and the code of one of its checkouts, both as they are at one moment, into refs of the same names here; false when the remote has no such code any more. */
	async fetchCode(machine: string, checkout: string): Promise<boolean> {
		const refs = [`${MACHINES}${machine}`, `${CODE}${machine}/${checkout}`];
		const run = await this.run([...FETCH, this.target.remote.url, ...refs.map((ref) => `+${ref}:${ref}`)]);
		if (run.code === 0) return true;
		if (/couldn't find remote ref/i.test(run.err)) return false;
		throw new KalfaError(remoteFault(run.err));
	}
}
