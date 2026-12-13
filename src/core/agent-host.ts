// The session host as the host of Agents (ADR 0005): it lists its live
// sessions with the Agent and role each was started with, starts a session for
// an Agent with its first prompt, types a prompt into a live session, and
// closes a session once its turn has ended. The nudge of a request thread and
// the close of its request sessions go through it. booster is the only such host:
// Herdr knows no Agents, so a session in Herdr gets its threads at its session
// start instead.
import { type Role, ROLES } from './agents.ts';
import { type BoosterExec, boosterCli, boosterProjects } from './booster.ts';
import { KalfaError } from './errors.ts';
import type { HostName } from './host-session.ts';
import { projectKey } from './memory/home.ts';
import { onPath } from './path-lookup.ts';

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

export interface AgentHost {
	readonly name: HostName;
	/** The live sessions. */
	sessions(): HostAgentSession[];
	/** The folder of the repository with the project key `key`, from the host's Project list. */
	folderOf(key: string): string | undefined;
	/** Starts an agent session for `agent` in `dir` with `prompt` as its first; returns its id. */
	start(dir: string, agent: string, role: Role, prompt: string): string;
	/** Sends `text` to the session `id` as its agent's next turn: booster keeps it while the agent works or asks. */
	prompt(id: string, text: string): void;
	/** Ends the session `id` once its agent's turn has ended, after the prompts that wait in it; so a session may close itself. */
	closeWhenIdle(id: string): void;
}

/** Whether kalfa typed `prompt` into the session through its host: a request thread's nudge, a worker's first prompt, or its result where the Operator does not talk to the session. Another session's work waits on it. */
export const isAgentPrompt = (prompt: string): boolean => /^kalfa (request \S+|worker|worker result): /.test(prompt);

const isRole = (value: unknown): value is Role => ROLES.some((role) => role === value);

/** booster through its command line: `list -json`, `project list -json`, `new`, `prompt` and `close -idle`. */
export function boosterAgentHost(exec: BoosterExec = boosterCli): AgentHost {
	return {
		name: 'booster',
		sessions() {
			let data: unknown;
			try {
				data = JSON.parse(exec(['list', '-json']));
			} catch (error) {
				throw new KalfaError(`booster list -json: ${(error as Error).message}`);
			}
			if (!Array.isArray(data)) throw new KalfaError('booster list -json printed no list');
			return data.flatMap((s: { id?: unknown; dir?: unknown; kind?: unknown; kalfaAgent?: unknown; kalfaRole?: unknown }) =>
				typeof s.id === 'string' && typeof s.dir === 'string'
					? [{ id: s.id, dir: s.dir, agent: typeof s.kalfaAgent === 'string' && s.kalfaAgent ? s.kalfaAgent : undefined, role: isRole(s.kalfaRole) ? s.kalfaRole : undefined, shell: s.kind === 'shell' }]
					: [],
			);
		},
		folderOf: (key) => boosterProjects(exec)?.find((project) => projectKey(project.dir) === key)?.dir,
		start: (dir, agent, role, prompt) => exec(['new', '-kind', 'claude', '-dir', dir, '-agent', agent, '-role', role, '-prompt', prompt]).trim(),
		prompt: (id, text) => void exec(['prompt', id, text]),
		closeWhenIdle: (id) => void exec(['close', '-idle', id]),
	};
}

/** Finds the Agent host of a machine; the tests give a fake one. */
export type HostOf = (env: NodeJS.ProcessEnv) => AgentHost | undefined;

/** The Agent host of this machine: booster, when its program is on PATH. */
export const agentHostOf: HostOf = (env) => (onPath(env, 'booster') ? boosterAgentHost() : undefined);
