// An orchestrator session (ADR 0005): it holds one piece of the Operator's work
// with several parts together, so the main session stays free. `kalfa
// orchestrator` starts it from a session the Operator talks to: a Task in the
// main checkout of the Agent's repository, with that session as its starter,
// and a session there with the Task as its first prompt. The Task has a name of
// its own and no branch, since an orchestrator changes no file; its line of work
// is how the session finds it (src/core/own-task.ts). Its parts are the Tasks of
// the workers it starts (`kalfa worker`) and the request threads it sends
// (`kalfa request new`): both commands add the part to the Task Record, and the
// part's own record keeps the state (src/modules/parts.ts). The Operator does
// not talk to it, so results and answers come as prompts. The close of its Task
// reports and ends the session as a worker's does (worker.ts).
import { startTask } from '../../src/cli/commands/task.ts';
import { UnknownRole } from '../../src/core/agent-host.ts';
import type { Agent } from '../../src/core/agents.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { type HostSession, sessionHere } from '../../src/core/host-session.ts';
import { readLine, writeLine } from '../../src/core/line-of-work.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { isOrchestrator, nameSession, orchestratorTask, type OrchestratorTask } from '../../src/core/own-task.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { loadProject } from '../../src/core/project.ts';
import { samePath } from '../../src/core/same-path.ts';
import { type TaskRecord, taskIdOf, type WorkPart } from '../../src/core/task-record.ts';
import { changeRecord, readRecord } from '../../src/core/task-store.ts';
import { gitRun } from '../../src/core/worktree.ts';
import { goOnHere, heldTask, taskHeldBy } from './elsewhere.ts';
import { reportingCheckout, setStarter, type StartDeps } from './worker.ts';

/** The work given to an orchestrator. The goal and the finish line are empty where it goes on with the Task of a session on another machine, which has them. */
export interface OrchestratorOrder {
	/** The name of its Task. */
	name: string;
	goal: string;
	doneWhen: string;
	/** A Plan page of the repository, by path from its root. */
	plan?: string;
}

export interface OrchestratorStart {
	task: string;
	/** The main checkout it runs in. */
	dir: string;
	/** The host's id of the session. */
	session: string;
	/** What was done before the session started, for the output. */
	note: string;
}

/** The orchestrator's first prompt: one line, since the host types it into the session. */
export const orchestratorPrompt = (agent: string, starter: HostSession, task: string): string =>
	[
		`kalfa orchestrator: Agent ${agent} gives this session work with several parts, which the Operator asked for in session ${starter.id}, as Task ${task}.`,
		`Read the Task: kalfa task show --handoff --task ${task}.`,
		"Give each part to a worker (kalfa worker, this Agent's repository) or to another Agent (kalfa request new), and change no file yourself; the orchestrator skill says how. Record each logical Section with kalfa section close. Test the whole against the Done when line, then close the Task with kalfa task close when it holds or cannot hold.",
		'The close reports to that session.',
	].join(' ');

/** The branch whose sessions would take the Task `task` for their own, since a branch names its Task. */
const branchOfTask = (main: string, task: string, git = gitRun): string | undefined =>
	git(main, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
		.split('\n')
		.find((branch) => branch && taskIdOf(branch) === task);

/** The open Task an earlier start of this orchestrator made, if any, with what is known of it when a session on another machine holds it; a name that another Task has is refused. */
function earlierTask(main: string, task: string, { git, env, here }: StartDeps): { record: TaskRecord; notes: string[] } | undefined {
	const record = readRecord(main, task, env);
	if (record?.header.parts && record.header.status === 'open') {
		const held = taskHeldBy(task, main, record.header.session, env);
		return { record, notes: held ? goOnHere(heldTask(record, main, held, `kalfa orchestrator --name ${task} --here`, env), here, env) : [] };
	}
	if (record) throw new KalfaError(`Task '${task}' exists (${record.header.status}${record.header.parts ? '' : ', and is no orchestrator\'s'}); give another --name`);
	const branch = branchOfTask(main, task, git);
	if (branch) throw new KalfaError(`--name ${task}: the branch ${branch} has the Task of that name, so its sessions would write in the orchestrator's; give another --name`);
	return undefined;
}

/** Starts an orchestrator of `agent`, in the main checkout of the Agent's repository, for the session `starter`, after the checks that keep its close able to report. A start the host refused runs again with the same Task. */
export function startOrchestrator(starter: HostSession, agent: Agent, order: OrchestratorOrder, deps: StartDeps): OrchestratorStart {
	const { host, env } = deps;
	const main = reportingCheckout(agent, 'orchestrator', deps);
	const task = taskIdOf(order.name);
	if (!task) throw new KalfaError(`--name '${order.name}' names no Task: give letters, digits or dashes`);
	const earlier = earlierTask(main, task, deps);
	if (!earlier && !(order.goal && order.doneWhen)) throw new KalfaError(`there is no open Task '${task}' of an orchestrator to go on with: give the goal and --done-when "<finish line>" of a new one`);
	const running = host.sessions().find((s) => {
		const line = s.role === 'orchestrator' ? readLine(env, sessionHere(host.name, s.id, env)) : undefined;
		return line?.task === task && samePath(mainCheckout(line.repo), main);
	});
	if (running) throw new KalfaError(`orchestrator session ${running.id} already works on Task ${task}; give another --name for other work`);
	const note = earlier ? [...earlier.notes, reuse(main, earlier.record, starter, env)].join('\n') : `Task ${task} started: ${startTask(loadProject(main)!, task, { goal: order.goal, doneWhen: order.doneWhen, plan: order.plan, starter, parts: [] }, env)}`;
	let session: string;
	try {
		session = host.start(main, agent.name, 'orchestrator', orchestratorPrompt(agent.name, starter, task));
	} catch (error) {
		const stays = `Task ${task} stays open, so the same command can run again`;
		if (!(error instanceof UnknownRole)) throw new KalfaError(`${host.name} could not start the orchestrator session: ${(error as Error).message}. ${stays}`);
		throw new KalfaError(`this ${host.name} cannot start an orchestrator session: it is older than that role (${error.message}). ${stays} once a newer ${host.name} runs. Until then this session starts the parts itself, with kalfa worker and kalfa request new`);
	}
	const held = sessionHere(host.name, session, env);
	writeLine(env, held, { task, repo: main });
	nameSession(main, task, held, env);
	return { task, dir: main, session, note };
}

/** Uses the Task of an earlier start as it is, but its close reports to the session that starts it now. */
function reuse(main: string, record: TaskRecord, starter: HostSession, env: NodeJS.ProcessEnv): string {
	setStarter(main, record, starter, env);
	return `Task ${record.id} exists from an earlier start: using it, with the goal and the Done when line it has`;
}

/** The open Task of the orchestrator session this runs in, to list a new part in; none in any other session. An orchestrator without one starts no part. */
export function partsList(env: NodeJS.ProcessEnv): OrchestratorTask | undefined {
	if (!isOrchestrator(env)) return undefined;
	const own = orchestratorTask(env);
	if (!own) throw new KalfaError('this orchestrator session has no Task to list the part in; record a Section in it first, which makes it the session\'s own again: kalfa section close "<title>" --task <id>');
	if (own.record.header.status !== 'open') throw new KalfaError(`Task ${own.record.id} of this orchestrator session is closed, so it starts no new part`);
	return own;
}

/** The project a part that is a Task names, if any; a part from before 2026-12-13 names the folder. */
const projectOf = ({ project, repo }: Extract<WorkPart, { task: string }>): string | undefined => project ?? (repo && projectKey(repo));

const isSamePart = (a: WorkPart, b: WorkPart): boolean => ('task' in a ? 'task' in b && a.task === b.task && projectOf(a) === projectOf(b) : 'thread' in b && a.thread === b.thread);

/** Adds `part` to the list, once; returns the line that says so. */
export function listPart({ record: { id }, repo }: OrchestratorTask, part: WorkPart, env: NodeJS.ProcessEnv): string {
	changeRecord(repo, id, env, `part ${'task' in part ? part.task : part.thread}`, (record) => {
		if (!record) throw new KalfaError(`no Task Record '${id}' in ${repo} to list the part in`);
		const parts = record.header.parts ?? [];
		return parts.some((p) => isSamePart(p, part)) ? record : { ...record, header: { ...record.header, parts: [...parts, part] } };
	});
	return `Task ${id} lists it as a part.`;
}

/** The part a worker's Task is, in the main checkout `main` of its repository; it names the project where that is not the checkout of the orchestrator's own record. */
export const taskPart = (own: OrchestratorTask, task: string, main: string): WorkPart => (samePath(main, own.repo) ? { task } : { task, project: projectKey(main) });
