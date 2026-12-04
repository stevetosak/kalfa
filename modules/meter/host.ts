// The session host: the program that owns the session's terminal, so it can
// tell when the agent's turn ended and type into the session. Auto mode's
// Reset needs one; a session no host owns cannot reset itself. booster comes
// first: a booster session started inside Herdr is booster's.
import { execFileSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { herdrCli, type HerdrExec, inHerdr } from '../herdr/launcher.ts';

export type HostName = 'booster' | 'herdr';

/** This session in its host: the host's name and its own id of the session (a booster session id, a Herdr pane). */
export interface HostSession {
	host: HostName;
	id: string;
}

/** What the Reset waiter asks of a host; each call throws when the host refuses. */
export interface HostDriver {
	/** Returns when the agent's turn ended and nothing wakes it by itself; throws after `timeoutMs`. */
	waitTurnEnd(id: string, timeoutMs: number): void;
	/** The agent's own session id (the harness's), which /clear changes. */
	agentSession(id: string): string | undefined;
	/** Types `text` into the session and submits it. */
	prompt(id: string, text: string): void;
}

function onPath(env: NodeJS.ProcessEnv, program: string): boolean {
	return (env.PATH ?? '').split(delimiter).some((dir) => {
		if (!dir) return false;
		try {
			accessSync(join(dir, program), constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});
}

/** The host of the session this runs in, if any. */
export function hostOf(env: NodeJS.ProcessEnv): HostSession | undefined {
	if (env.BOOSTER_SESSION_ID && env.BOOSTER_SOCKET && onPath(env, 'booster')) return { host: 'booster', id: env.BOOSTER_SESSION_ID };
	if (inHerdr(env) && env.HERDR_PANE_ID) return { host: 'herdr', id: env.HERDR_PANE_ID };
	return undefined;
}

export type BoosterExec = (args: string[]) => string;

export const boosterCli: BoosterExec = (args) => execFileSync('booster', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** booster's CLI: `wait` for an idle agent, `list -json` for its session id, `prompt` to type. */
export function boosterDriver(exec: BoosterExec = boosterCli): HostDriver {
	return {
		waitTurnEnd: (id, timeoutMs) => void exec(['wait', '-timeout', `${Math.ceil(timeoutMs / 1000)}s`, id]),
		agentSession: (id) => {
			const sessions = JSON.parse(exec(['list', '-json'])) as { id?: string; agent?: unknown }[];
			const agent = sessions.find((s) => s.id === id)?.agent;
			return typeof agent === 'string' && agent ? agent : undefined;
		},
		prompt: (id, text) => void exec(['prompt', id, text]),
	};
}

/** Herdr reports a finished turn in an unfocused pane as done, not idle; /clear through `agent prompt` errors as stalled but clears. */
export function herdrDriver(exec: HerdrExec = herdrCli): HostDriver {
	return {
		waitTurnEnd: (id, timeoutMs) => void exec(['agent', 'wait', id, '--until', 'idle', '--until', 'done', '--timeout', String(timeoutMs)]),
		agentSession: (id) => {
			const answer = JSON.parse(exec(['agent', 'get', id])) as { result?: { agent?: { agent_session?: { value?: unknown } } } };
			const value = answer.result?.agent?.agent_session?.value;
			return typeof value === 'string' ? value : undefined;
		},
		prompt: (id, text) => {
			try {
				exec(['agent', 'prompt', id, text]);
			} catch (error) {
				if (text !== '/clear') throw error;
			}
		},
	};
}

export const driverOf = (host: HostName): HostDriver => (host === 'booster' ? boosterDriver() : herdrDriver());

