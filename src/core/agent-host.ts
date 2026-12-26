// The session host as the host of Agents (ADR 0005): it lists its live
// sessions with the Agent and role each was started with, starts a session for
// an Agent with its first prompt, types a prompt into a live session, and
// closes a session once its turn has ended, one that finished its Task with a
// line on what came of it. It also tells the Operator that a result waits for a
// session (waiting-results.ts). The nudge of a request thread and the close of
// its request sessions go through it. booster is the only such host: Herdr knows
// no Agents, so a session in Herdr gets its threads at its session start instead.
import { type Role, ROLES } from './agents.ts';
import { type BoosterExec, boosterCli, boosterProjects, boosterWithin } from './booster.ts';
import { KalfaError } from './errors.ts';
import type { HostName } from './host-session.ts';
import { projectKey } from './memory/home.ts';
import { onPath } from './path-lookup.ts';
import { resultOfPrompt } from './waiting-results.ts';

/** One live session of the host. */
export interface HostAgentSession {
	/** The host's id of the session. */
	id: string;
	dir: string;
	/** The Agent and role the session was started with; none for a session started without. */
	agent?: string;
	role?: Role;
	/** A shell of the Operator's, where a prompt would be typed as a command. */
	shell?: boolean;
}

/** The host is older than the role: it starts no session with it, and nothing was started. */
export class UnknownRole extends KalfaError {}

export interface AgentHost {
	readonly name: HostName;
	/** The live sessions. */
	sessions(): HostAgentSession[];
	/** The folder of the repository with the project key `key`, from the host's Project list. */
	folderOf(key: string): string | undefined;
	/** Starts an agent session for `agent` in `dir` with `prompt` as its first; returns its id. Throws UnknownRole when the host is older than `role`. */
	start(dir: string, agent: string, role: Role, prompt: string): string;
	/** Sends `text` to the session `id` as its agent's next turn: booster keeps it while the agent works or asks, and while the Operator's unsent text stands in the input. Throws why, in a few words, when the host did not take it. */
	prompt(id: string, text: string): void;
	/** Ends the session `id` once its agent's turn has ended, after the prompts that wait in it; so a session may close itself. */
	closeWhenIdle(id: string): void;
	/** Ends the session `id` as closeWhenIdle does, as one that did its Task: the host keeps showing it, with `text`, until the Operator has seen the result. A host older than this only ends it. `text` is one line with words in it. Throws why, in a few words, when the host does not end it. */
	closeFinished(id: string, task: string, text: string): void;
	/**
	 * Tells the Operator that a result waits: for the session `session`, or for the
	 * main session of `agent` when that one does not live or none is given. `line`
	 * says what ended. Throws why, in a few words, when the host tells no one.
	 */
	resultWaits(agent: string, session: string | undefined, line: string): void;
}

/** Whether kalfa typed `prompt` into the session through its host: a request thread's nudge, the first prompt of a worker or an orchestrator, or the result of work that ended, with its id where the Operator talks to the session. Another session's work waits on it. */
export const isAgentPrompt = (prompt: string): boolean => /^kalfa (request \S+|worker|worker result|orchestrator): /.test(prompt) || !!resultOfPrompt(prompt);

const isRole = (value: unknown): value is Role => ROLES.some((role) => role === value);

/** booster's status for a wrong command line, also for a command it does not know; its whole usage text is on stderr then. */
const BOOSTER_USAGE = 2;

/** Why a run of booster's `command` failed, on one line: the first one on its stderr, without the time its log writes before it. */
function boosterFailure(command: string, error: unknown): string {
	const { status, stderr, message } = error as { status?: number; stderr?: string; message: string };
	if (status === BOOSTER_USAGE) return `booster does not know the command '${command}'`;
	const [first = ''] = (stderr?.trim() || message).split('\n', 1);
	return `booster ${command}: ${first.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d /, '')}`;
}

/** How booster's core says that it does not know a session's role. */
const REFUSED_ROLE = /\bis not a role\b/;

/** booster through its command line: `list -json`, `project list -json`, `new`, `prompt`, `close -idle` and `result`. */
export function boosterAgentHost(exec: BoosterExec = boosterCli): AgentHost {
	const closeWhenIdle = (id: string): void => void exec(['close', '-idle', id]);
	return {
		name: 'booster',
		sessions() {
			let data: unknown;
			try {
				data = JSON.parse(exec(['list', '-json']));
			} catch (error) {
				throw new KalfaError(boosterFailure('list -json', error));
			}
			if (!Array.isArray(data)) throw new KalfaError('booster list -json printed no list');
			return data.flatMap((s: { id?: unknown; dir?: unknown; kind?: unknown; kalfaAgent?: unknown; kalfaRole?: unknown }) =>
				typeof s.id === 'string' && typeof s.dir === 'string'
					? [{ id: s.id, dir: s.dir, agent: typeof s.kalfaAgent === 'string' && s.kalfaAgent ? s.kalfaAgent : undefined, role: isRole(s.kalfaRole) ? s.kalfaRole : undefined, shell: s.kind === 'shell' }]
					: [],
			);
		},
		folderOf: (key) => boosterProjects(exec)?.find((project) => projectKey(project.dir) === key)?.dir,
		start(dir, agent, role, prompt) {
			try {
				return exec(['new', '-kind', 'claude', '-dir', dir, '-agent', agent, '-role', role, '-prompt', prompt]).trim();
			} catch (error) {
				const reason = boosterFailure('new', error);
				throw REFUSED_ROLE.test(reason) ? new UnknownRole(reason) : new KalfaError(reason);
			}
		},
		prompt(id, text) {
			try {
				exec(['prompt', id, text]);
			} catch (error) {
				throw new KalfaError(boosterFailure('prompt', error));
			}
		},
		closeWhenIdle,
		closeFinished(id, task, text) {
			try {
				exec(['close', '-idle', '-finished', task, id, text]);
			} catch (error) {
				// A booster older than -finished ended nothing.
				if ((error as { status?: number }).status === BOOSTER_USAGE) return closeWhenIdle(id);
				throw new KalfaError(boosterFailure('close', error));
			}
		},
		resultWaits(agent, session, line) {
			try {
				exec(['result', '-agent', agent, ...(session ? ['-session', session] : []), line]);
			} catch (error) {
				throw new KalfaError(boosterFailure('result', error));
			}
		},
	};
}

/** Finds the Agent host of a machine; the tests give a fake one. */
export type HostOf = (env: NodeJS.ProcessEnv) => AgentHost | undefined;

/** The Agent host of this machine: booster, when its program is on PATH. For a caller that has no time to wait for it, each question to it ends after `timeout` ms. */
export const hostWithin =
	(timeout?: number): HostOf =>
	(env) =>
		onPath(env, 'booster') ? boosterAgentHost(boosterWithin(timeout)) : undefined;

export const agentHostOf: HostOf = hostWithin();
