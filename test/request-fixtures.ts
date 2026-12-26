// Fixtures for the agents Module's tests: a machine with a registry of
// Agents, booster as a fake host, and the module's commands and handlers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { orchestratorCommand, requestCommand, workerCommand } from '../modules/agents/command.ts';
import { sessionStartHandler, taskCloseHandler } from '../modules/agents/handlers.ts';
import { adapters } from '../src/adapters/index.ts';
import type { Command } from '../src/cli/command.ts';
import { sectionCommand, taskCommand } from '../src/cli/commands/task.ts';
import type { AgentHost, HostAgentSession, HostOf } from '../src/core/agent-host.ts';
import { registryPath } from '../src/core/agents.ts';
import type { HostSession } from '../src/core/host-session.ts';
import { KalfaError } from '../src/core/errors.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import type { HandlerContext } from '../src/core/modules.ts';
import { loadProject } from '../src/core/project.ts';
import { loadSettings } from '../src/core/settings.ts';
import { readRecord } from '../src/core/task-store.ts';
import { coreModule } from '../src/modules/core.ts';
import { loadHomeSync } from '../src/modules/index.ts';
import { plannerModule } from '../modules/planner/handlers.ts';
import { fakeAdapter, registry } from './fakes.ts';
import { captureIo, gitRepo, tempRepo } from './helpers.ts';
import { cloned } from './space-fixtures.ts';
import { putRecord } from './task-fixtures.ts';

const REGISTRY = ['schema: 1', 'agents:', '  infra:', '    store: github.com/o/infra', '  work:', '    store: github.com/o/app', '  tools:', '    store: github.com/o/tools', '  new: {}', ''].join('\n');

function repoWithOrigin(name: string): string {
	const repo = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', `git@github.com:o/${name}.git`]);
	return repo;
}

/** The name of the tests' machine, and the name of a session of its booster. */
export const HERE = 'one';
export const named = (id: string, machine = HERE): HostSession => ({ host: 'booster', id, machine });

/** A machine with the agents Module on and the registry; the repositories of three Agents, and a fourth Agent with none yet. */
export function machine(modules = '[agents]') {
	const home = tempRepo({ '.config/kalfa/config.yaml': `schema: 1\nmachine: ${HERE}\nmodules: ${modules}\n` });
	const base: NodeJS.ProcessEnv = { HOME: home };
	mkdirSync(memoryHome(base), { recursive: true });
	writeFileSync(registryPath(memoryHome(base)), REGISTRY);
	return { base, app: repoWithOrigin('app'), infra: repoWithOrigin('infra'), tools: repoWithOrigin('tools') };
}

/** booster as the tests see it: the live sessions, the Project list, every start and prompt, and each result it was told of (Agent, session, line). */
export function fakeHost(sessions: HostAgentSession[] = [], folders: Record<string, string> = {}) {
	const calls: string[][] = [];
	const told: (string | undefined)[][] = [];
	let count = sessions.length;
	const host: AgentHost = {
		name: 'booster',
		sessions: () => sessions,
		folderOf: (key) => folders[key],
		start(dir, agent, role, prompt) {
			calls.push(['start', dir, agent, role, prompt]);
			const id = `new${count++}`;
			sessions.push({ id, dir, agent, role });
			return id;
		},
		prompt: (id, text) => void calls.push(['prompt', id, text]),
		closeWhenIdle: (id) => void calls.push(['close', id]),
		closeFinished: (id, task, text) => void calls.push(['finish', id, task, text]),
		resultWaits: (agent, session, line) => void told.push([agent, session, line]),
	};
	return { host, calls, sessions, told };
}

/** Every prompt the host was given, at a start or typed into a live session; each must pass the idle guard as another session's. */
export const promptsOf = (calls: readonly string[][]) => calls.flatMap((c) => (c[0] === 'start' ? [c[4]!] : c[0] === 'prompt' ? [c[2]!] : []));

/** Ends the session `id` in the fake host's list. */
export const end = (sessions: HostAgentSession[], id: string) => sessions.splice(sessions.findIndex((s) => s.id === id), 1);

/** The environment of a booster session with the id `id`. */
export const inSession = (base: NodeJS.ProcessEnv, id: string): NodeJS.ProcessEnv => ({ ...base, BOOSTER_SESSION_ID: id, BOOSTER_SOCKET: '/run/booster.sock' });

/** `kalfa agents request …`, and as `worker <id> …` the worker of a request. */
export async function request(cwd: string, env: NodeJS.ProcessEnv, args: string[], stdin = '', host?: AgentHost) {
	const io = captureIo(cwd, env, stdin);
	try {
		const [word, id = '', ...rest] = args;
		const code = word === 'worker' ? await workerCommand(adapters, () => host, loadHomeSync).run(['--for', id, ...rest], io) : await requestCommand(() => host).run(args, io);
		return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: undefined as string | undefined };
	} catch (error) {
		if (error instanceof KalfaError) return { code: 1, out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: error.message };
		throw error;
	}
}

export function handlerContext(cwd: string, env: NodeJS.ProcessEnv): HandlerContext {
	return { project: loadProject(cwd), settings: loadSettings(env), env, capabilities: new Set(['context-injection']) };
}

/** A command that starts a session, run in `cwd`. */
const starts = (command: (hostOf: HostOf) => Command) => async (cwd: string, env: NodeJS.ProcessEnv, args: string[], host?: AgentHost) => {
	const io = captureIo(cwd, env, '');
	try {
		const code = await command(() => host).run(args, io);
		return { code, out: io.stdout.join('\n'), error: undefined as string | undefined };
	} catch (error) {
		if (error instanceof KalfaError) return { code: 1, out: io.stdout.join('\n'), error: error.message };
		throw error;
	}
};

/** `kalfa agents worker` and `kalfa agents orchestrator`, run in `cwd`. */
export const worker = starts((hostOf) => workerCommand(adapters, hostOf, loadHomeSync));
export const orchestrator = starts((hostOf) => orchestratorCommand(hostOf, loadHomeSync));

export const ownArgs = (branch = 'feat/own') => ['--branch', branch, 'Make', 'my change', '--done-when', 'it is merged'];

/** The main session of Agent infra, i1, beside another session of it and a shell, with its repository on disk. */
export function ownMachine() {
	const { base, infra, app, tools } = machine();
	const repo = cloned();
	const { host, calls, sessions, told } = fakeHost(
		[
			{ id: 'i1', dir: infra, agent: 'infra', role: 'main' },
			{ id: 'i2', dir: infra },
			{ id: 'sh', dir: infra, shell: true },
		],
		{ 'github.com/o/infra': repo.main },
	);
	const main = { ...inSession(base, 'i1'), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' };
	return { base, infra, app, tools, repo, host, calls, sessions, told, main, worktree: join(repo.dir, 'proj.worktrees', 'feat-own') };
}

/** Starts the worker from `env`, closes its Task with `doneWhen`, and returns what its close does. */
export async function ownClose(setup: ReturnType<typeof ownMachine>, env: NodeJS.ProcessEnv, doneWhen: string) {
	assert.equal((await worker(setup.infra, env, ownArgs(), setup.host)).error, undefined);
	setup.calls.length = 0;
	const record = readRecord(setup.repo.main, 'feat-own', setup.base)!;
	const closed = { ...record, header: { ...record.header, status: 'closed' as const, closed: '2026-12-12' }, close: new Map([['Done when', doneWhen]]) };
	putRecord(setup.worktree, closed, setup.base);
	const id = setup.sessions.at(-1)!.id;
	const closeIn = (session: NodeJS.ProcessEnv) =>
		taskCloseHandler(() => setup.host)({ name: 'task.close', task: 'feat-own', record: record.path, session: 's', cwd: setup.worktree } as never, handlerContext(setup.worktree, session));
	return { id, closed, closeIn, worker: { ...inSession(setup.base, id), KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' } };
}

/** The environment of a booster session with a role of an Agent. */
export const agentEnv = (base: NodeJS.ProcessEnv, id: string, role: string, agent = 'infra'): NodeJS.ProcessEnv => ({ ...inSession(base, id), KALFA_AGENT: agent, KALFA_AGENT_ROLE: role });

/** The modules of a session on this machine, with the fake host. */
export const modulesOf = (host: AgentHost) => registry(coreModule, plannerModule, { name: 'agents', handlers: { 'session.start': sessionStartHandler(() => host), 'task.close': taskCloseHandler(() => host) } });

/** `kalfa planner task …` or `kalfa planner section …` in `cwd`. */
export async function cli(host: AgentHost, cwd: string, env: NodeJS.ProcessEnv, argv: string[], stdin = '') {
	const io = captureIo(cwd, env, stdin);
	const [name, ...rest] = argv;
	const command = (name === 'section' ? sectionCommand : taskCommand)(new Map([['fake', fakeAdapter]]), modulesOf(host));
	try {
		return { code: await command.run(rest, io), out: io.stdout.join('\n'), err: io.stderr.join('\n'), error: undefined as string | undefined };
	} catch (error) {
		if (error instanceof KalfaError) return { code: 1, out: io.stdout.join('\n'), err: '', error: error.message };
		throw error;
	}
}
