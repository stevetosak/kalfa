// git over the network, under a limit. git starts ssh, and ssh would go on when
// only git is stopped, so both run in a process group of their own, which the
// limit ends as a whole: first with a word, so that git takes its lock files
// and half packs away, then for good.
import { spawn } from 'node:child_process';
import { gitArgs, gitEnv } from './git-run.ts';

/** How long git has to clean up, inside the limit. */
const GRACE_MS = 300;

export interface RemoteRun {
	/** The exit code; none when a signal ended it. */
	code: number | null;
	out: string;
	err: string;
	/** Whether the limit ended it. */
	late: boolean;
}

/** When a sync has to be done, in milliseconds since the epoch; `Infinity` for one that nobody waits for. */
export type Deadline = number;

export const timeLeft = (deadline: Deadline): number => deadline - Date.now();

/** Runs git in `cwd` until `deadline`. */
export function gitUntil(cwd: string, args: readonly string[], env: Record<string, string>, deadline: Deadline): Promise<RemoteRun> {
	const left = timeLeft(deadline);
	if (left <= GRACE_MS) return Promise.resolve({ code: null, out: '', err: '', late: true });
	return new Promise((resolve, reject) => {
		const child = spawn('git', gitArgs(args), { cwd, env: gitEnv(env), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
		const [out, err]: [Buffer[], Buffer[]] = [[], []];
		let late = false;
		const end = (signal: NodeJS.Signals) => {
			late = true;
			try {
				process.kill(-child.pid!, signal);
			} catch {
				// It has ended in the meantime.
			}
		};
		const timers = Number.isFinite(left) ? [setTimeout(() => end('SIGTERM'), left - GRACE_MS), setTimeout(() => end('SIGKILL'), left)] : [];
		child.stdout.on('data', (part: Buffer) => out.push(part));
		child.stderr.on('data', (part: Buffer) => err.push(part));
		child.on('error', reject);
		child.on('close', (code) => {
			for (const timer of timers) clearTimeout(timer);
			resolve({ code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8'), late });
		});
	});
}
