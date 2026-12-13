// The remote's side of a Shared home: the one branch that every machine shares,
// read into a ref of this home and written from a commit of it. It is named by
// its URL in each command, so the home's own git settings hold nothing of it.
import { KalfaError } from '../../src/core/errors.ts';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Git } from './git-run.ts';
import { ALONE, commitOf, homeGit } from './home-git.ts';
import { type Deadline, gitUntil, type RemoteRun } from './limited-git.ts';
import { remoteFault, sshCommand } from './remote.ts';
import type { SyncTarget } from './settings.ts';

/** The branch that every machine shares. It is not a name that a rule protects. */
export const BRANCH = 'memory';
/** The remote's branch as it was at the last fetch or push, so git can say what waits. */
export const REMOTE_REF = `refs/remotes/kalfa/${BRANCH}`;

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

	/** Reads the remote's branch into REMOTE_REF; false when it has none yet. */
	async fetch(): Promise<boolean> {
		const run = await this.run(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--no-auto-gc', this.target.remote.url, `refs/heads/${BRANCH}`]);
		if (run.code === 0) {
			this.git.run(['update-ref', REMOTE_REF, commitOf(this.git, 'FETCH_HEAD')!]);
			return true;
		}
		if (!/couldn't find remote ref/i.test(run.err)) throw new KalfaError(remoteFault(run.err));
		this.git.run(['update-ref', '-d', REMOTE_REF]);
		return false;
	}

	/** Sends the commit `head`; `moved` when the remote has something new itself. */
	async push(head: string): Promise<'sent' | 'moved'> {
		const run = await this.run(['push', '--quiet', '--porcelain', '--no-verify', this.target.remote.url, `${head}:refs/heads/${BRANCH}`]);
		if (run.code === 0) {
			this.git.run(['update-ref', REMOTE_REF, head]);
			return 'sent';
		}
		const said = `${run.out}\n${run.err}`;
		if (/\[(?:remote )?rejected\].*(?:fetch first|non-fast-forward|cannot lock ref|failed to update ref|reference already exists|stale info)/.test(said)) return 'moved';
		throw new KalfaError(remoteFault(said));
	}
}
