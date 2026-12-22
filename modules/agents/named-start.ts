// The start of a session whose Task has a name and no branch (ADR 0005): an
// orchestrator (orchestrator.ts), and a worker whose work has no file of the
// repository as its result (worker.ts). Neither changes a file of it, so there
// is no branch, no worktree and no build: the session runs in the main checkout
// of the Agent's repository, beside the others there. Its line of work is how it
// finds its Task, and the Task Record names the session, for a program that
// looks for it (src/core/own-task.ts). A name is taken by one Task: an
// orchestrator's and a worker's, a branch's and a closed one's count alike.
import { startTask } from '../../src/cli/commands/task.ts';
import { UnknownRole } from '../../src/core/agent-host.ts';
import { type Agent, aRole, type TaskRole } from '../../src/core/agents.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { sessionHere } from '../../src/core/host-session.ts';
import { readLine, writeLine } from '../../src/core/line-of-work.ts';
import { nameSession, namedRole } from '../../src/core/own-task.ts';
import { mainCheckout } from '../../src/core/private-dir.ts';
import { loadProject } from '../../src/core/project.ts';
import { samePath } from '../../src/core/same-path.ts';
import { type TaskRecord, taskIdOf } from '../../src/core/task-record.ts';
import { readRecord } from '../../src/core/task-store.ts';
import type { WorkKind } from '../../src/core/work-kind.ts';
import { gitRun } from '../../src/core/worktree.ts';
import { goOnHere, heldTask, taskHeldBy } from './elsewhere.ts';
import { reportingCheckout, requireWork, setStarter, type StartDeps, type Started, type Work, type WorkSource } from './start.ts';

/** The work given to a session under a name. */
export interface NamedOrder extends Work {
	/** The name of its Task. */
	name: string;
	/** A Plan page of the repository, by path from its root. */
	plan?: string;
}

/** What differs between the sessions with a name. */
export interface NamedKind {
	role: TaskRole;
	source: WorkSource;
	/** The command that starts it, up to the name: `kalfa agents worker`. */
	command: string;
	/** Its first prompt, on one line, since the host types it into the session. */
	prompt(task: string, workKind: WorkKind | undefined): string;
	/** What the starting session does while the host is older than the role. */
	meanwhile?: string;
}

/** The branch whose sessions would take the Task `task` for their own, since a branch names its Task. */
const branchOfTask = (main: string, task: string, git = gitRun): string | undefined =>
	git(main, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
		.split('\n')
		.find((branch) => branch && taskIdOf(branch) === task);

/** Whether an earlier start for the same thread, or for a session of the Operator's, made the Task. */
const isFrom = ({ header }: TaskRecord, source: WorkSource): boolean => ('thread' in source ? header.thread === source.thread : !!header.starter);

/** The open Task that an earlier start of this kind made, if any, with what is known of it when a session on another machine holds it; a name that another Task has is refused. */
function earlierTask(main: string, task: string, { role, source, command }: NamedKind, { git, env, here }: StartDeps): { record: TaskRecord; notes: string[] } | undefined {
	const record = readRecord(main, task, env);
	const isOfKind = !!record && namedRole(record) === role;
	if (record && isOfKind && record.header.status === 'open' && isFrom(record, source)) {
		const held = taskHeldBy(task, main, record.header.session, env);
		return { record, notes: held ? goOnHere(heldTask(record, main, held, `${command} --name ${task} --here`, env), here, env) : [] };
	}
	if (record) {
		const { status, thread } = record.header;
		const whose = isOfKind ? (thread ? `, for thread ${thread}` : '') : `, and is no ${role}'s${role === 'worker' ? ' with a name' : ''}`;
		throw new KalfaError(`Task '${task}' exists (${status}${whose}); give another --name`);
	}
	const branch = branchOfTask(main, task, git);
	if (branch) throw new KalfaError(`--name ${task}: the branch ${branch} has the Task of that name, so its sessions would write in the ${role}'s; give another --name`);
	return undefined;
}

/** Refuses a second session of the kind on a Task that a live one has. */
function refuseRunning(main: string, task: string, role: TaskRole, { host, env }: StartDeps): void {
	const running = host.sessions().find((s) => {
		const line = s.role === role ? readLine(env, sessionHere(host.name, s.id, env)) : undefined;
		return line?.task === task && samePath(mainCheckout(line.repo), main);
	});
	if (running) throw new KalfaError(`${role} session ${running.id} already works on Task ${task}; give another --name for other work`);
}

/** Uses the Task of an earlier start as it is, but its close reports to the session that starts it now. */
function reuse(main: string, record: TaskRecord, source: WorkSource, env: NodeJS.ProcessEnv): string {
	if ('starter' in source) setStarter(main, record, source.starter, env);
	return `Task ${record.id} exists from an earlier start: using it, with the goal and the Done when line it has`;
}

/** Starts the session on the Task, which stays when the host refuses, so the same command runs again. */
function startSession(main: string, task: string, workKind: WorkKind | undefined, agent: Agent, { role, prompt, meanwhile }: NamedKind, host: StartDeps['host']): string {
	try {
		return host.start(main, agent.name, role, prompt(task, workKind));
	} catch (error) {
		const stays = `Task ${task} stays open, so the same command can run again`;
		if (!(error instanceof UnknownRole)) throw new KalfaError(`${host.name} could not start the ${role} session: ${(error as Error).message}. ${stays}`);
		throw new KalfaError(`this ${host.name} cannot start ${aRole(role)} session: it is older than that role (${error.message}). ${stays} once a newer ${host.name} runs${meanwhile ? `. ${meanwhile}` : ''}`);
	}
}

/** Starts a session of `kind` for `agent`, in the main checkout of the Agent's repository, after the checks that keep its close able to report. A start the host refused runs again with the same Task. */
export function startNamed(kind: NamedKind, agent: Agent, order: NamedOrder, deps: StartDeps): Started {
	const { host, env } = deps;
	const { role, source } = kind;
	const main = reportingCheckout(agent, role, deps);
	const task = taskIdOf(order.name);
	if (!task) throw new KalfaError(`--name '${order.name}' names no Task: give letters, digits or dashes`);
	const earlier = earlierTask(main, task, kind, deps);
	if (!earlier) requireWork(order, `'${task}' of ${aRole(role)}`);
	refuseRunning(main, task, role, deps);
	const { goal, doneWhen, kind: workKind, plan } = order;
	const note = earlier ? reuse(main, earlier.record, source, env) : `Task ${task} started: ${startTask(loadProject(main)!, task, { goal, doneWhen, kind: workKind, plan, named: true, ...source, ...(role === 'orchestrator' && { parts: [] }) }, env)}`;
	const session = startSession(main, task, earlier ? earlier.record.header.kind : workKind, agent, kind, host);
	const held = sessionHere(host.name, session, env);
	writeLine(env, held, { task, repo: main });
	nameSession(main, task, held, env);
	return { task, dir: main, session, notes: [...(earlier?.notes ?? []), note] };
}
