// The session host: the program that owns the session's terminal, so it can
// tell when the agent's turn ended and type into the session. Auto mode's
// Reset needs one; a session no host owns cannot reset itself. booster comes
// first: a booster session started inside Herdr is booster's.
import { type BoosterExec, boosterCli } from '../../src/core/booster.ts';
import { boosterSession, herdrSession, type HostName, type HostSession } from '../../src/core/host-session.ts';
import { onPath } from '../../src/core/path-lookup.ts';
import { errorText, herdrCli, type HerdrExec, inHerdr } from '../herdr/launcher.ts';

export type { HostName, HostSession };

/** What a host shows of a session at one moment. */
export interface HostView {
	/** The agent's own session id (the harness's), which /clear changes. */
	agent?: string;
	/** Since when (epoch ms) the agent is idle; unset while it is not, or when the host does not say. */
	idleSince?: number;
}

/** What the Reset waiter asks of a host; each call throws when the host fails. */
export interface HostDriver {
	/** Returns when the agent's turn ended and nothing wakes it by itself; throws after `timeoutMs`. */
	waitTurnEnd(id: string, timeoutMs: number): void;
	view(id: string): HostView;
	/** Types `text` into the session and submits it; booster holds it until the agent can take it. */
	prompt(id: string, text: string): void;
	/**
	 * Types `text` only if the agent can take it at this moment; else the
	 * reason why not, with nothing typed and nothing kept. A host that cannot
	 * tell types it as `prompt` does.
	 */
	promptIfReady(id: string, text: string): string | undefined;
}

/** The host of the session this runs in, if any, with its program there to drive it. */
export function hostOf(env: NodeJS.ProcessEnv): HostSession | undefined {
	const booster = boosterSession(env);
	if (booster && onPath(env, 'booster')) return booster;
	const herdr = herdrSession(env);
	return herdr && inHerdr(env) ? herdr : undefined;
}

/** booster's exit code for a prompt that cannot be typed at this moment. */
const NOT_READY = 3;

/** A booster from before -if-ready: Go's flag package refuses the unknown flag, and nothing was sent. */
const lacksIfReady = (error: unknown): boolean => /not defined: -if-ready/.test(errorText(error));
/** A new booster command whose running core is from before -if-ready: the core took the prompt as a plain one, and keeps it. */
const queuedByOlderCore = (error: unknown): boolean => /older than -if-ready and queued/.test(errorText(error));

interface BoosterSessionInfo {
	id?: string;
	agent?: unknown;
	status?: { state?: string; since?: string };
}

/** booster's CLI: `wait` for an idle agent, `list -json` for its session id and state, `prompt` to type. */
export function boosterDriver(exec: BoosterExec = boosterCli): HostDriver {
	const prompt = (id: string, text: string) => void exec(['prompt', id, text]);
	return {
		waitTurnEnd: (id, timeoutMs) => void exec(['wait', '-timeout', `${Math.ceil(timeoutMs / 1000)}s`, id]),
		view: (id) => {
			const session = (JSON.parse(exec(['list', '-json'])) as BoosterSessionInfo[]).find((s) => s.id === id);
			const since = session?.status?.state === 'idle' ? Date.parse(session.status.since ?? '') : Number.NaN;
			return {
				...(typeof session?.agent === 'string' && session.agent && { agent: session.agent }),
				...(!Number.isNaN(since) && { idleSince: since }),
			};
		},
		prompt,
		promptIfReady: (id, text) => {
			try {
				exec(['prompt', '-if-ready', id, text]);
			} catch (error) {
				if ((error as { status?: unknown }).status === NOT_READY) return errorText(error).replace(/^not ready: */, '');
				if (lacksIfReady(error)) prompt(id, text);
				else if (!queuedByOlderCore(error)) throw error;
			}
			return undefined;
		},
	};
}

/** Herdr reports a finished turn in an unfocused pane as done, not idle; /clear through `agent prompt` errors as stalled but clears. */
export function herdrDriver(exec: HerdrExec = herdrCli): HostDriver {
	const prompt = (id: string, text: string) => {
		try {
			exec(['agent', 'prompt', id, text]);
		} catch (error) {
			if (text !== '/clear') throw error;
		}
	};
	return {
		waitTurnEnd: (id, timeoutMs) => void exec(['agent', 'wait', id, '--until', 'idle', '--until', 'done', '--timeout', String(timeoutMs)]),
		view: (id) => {
			const answer = JSON.parse(exec(['agent', 'get', id])) as { result?: { agent?: { agent_session?: { value?: unknown } } } };
			const value = answer.result?.agent?.agent_session?.value;
			return typeof value === 'string' ? { agent: value } : {};
		},
		prompt,
		promptIfReady: (id, text) => {
			prompt(id, text);
			return undefined;
		},
	};
}

export const driverOf = (host: HostName): HostDriver => (host === 'booster' ? boosterDriver() : herdrDriver());
