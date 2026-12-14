// Which Task a session works on when no command names one. A session works in
// the checkout of its Task's branch, so the branch names the Task. An
// orchestrator session (ADR 0005) changes no file and has no branch: it runs in
// the main checkout beside other sessions, another orchestrator among them, so
// the branch there says nothing about its Task. Its line of work does
// (line-of-work.ts): `kalfa orchestrator` writes it at the start, it is kept by
// the host's id of the session, which a /clear and a Reset do not change, and
// it stays on the orchestrator's own Task whatever other Task the session
// writes to. The Task Record names that session too, for a program that has the
// record and looks for its session, as booster's view does.
import { ROLE_ENV, type Role } from './agents.ts';
import { currentBranch } from './git.ts';
import { type HostSession, hostSessionOf, isElsewhere, sameSession, sessionWords } from './host-session.ts';
import { markLine, readLine } from './line-of-work.ts';
import { twoHomes } from './memory/homes.ts';
import { mainCheckout } from './private-dir.ts';
import { type TaskRecord, taskIdOf } from './task-record.ts';
import { changeRecord, readRecord } from './task-store.ts';

const ORCHESTRATOR: Role = 'orchestrator';

export const isOrchestrator = (env: NodeJS.ProcessEnv): boolean => env[ROLE_ENV] === ORCHESTRATOR;

/** An orchestrator's Task, and the main checkout that holds its record. */
export interface OrchestratorTask {
	record: TaskRecord;
	repo: string;
}

/** The Task of the orchestrator session this runs in, open or closed, in any folder; none when its line of work is gone or names another kind of Task. */
export function orchestratorTask(env: NodeJS.ProcessEnv): OrchestratorTask | undefined {
	const session = isOrchestrator(env) ? hostSessionOf(env) : undefined;
	const line = session && readLine(env, session);
	if (!line) return undefined;
	const record = readRecord(line.repo, line.task, env);
	return record?.header.parts ? { record, repo: mainCheckout(line.repo) } : undefined;
}

/** The id of the Task this session works on in the repository at `root`, whether its record exists or not; none on a detached HEAD, or in an orchestrator session whose Task is not here. */
export function ownTaskId(root: string, env: NodeJS.ProcessEnv): string | undefined {
	if (isOrchestrator(env)) {
		const own = orchestratorTask(env);
		return own?.repo === mainCheckout(root) ? own.record.id : undefined;
	}
	const branch = currentBranch(root);
	return branch ? taskIdOf(branch) : undefined;
}

/** The open Task this session works on in the repository at `root`. */
export function ownOpenTask(root: string, env: NodeJS.ProcessEnv): TaskRecord | undefined {
	const id = ownTaskId(root, env);
	const record = id ? readRecord(root, id, env) : undefined;
	return record?.header.status === 'open' ? record : undefined;
}

/** The session on another machine that the record names for its Task: the orchestrator that has it, or the session that started its worker and gets the result. None on a machine that does not sync, which no such Task reaches. */
export function heldElsewhere({ header }: TaskRecord, env: NodeJS.ProcessEnv): (HostSession & { machine: string }) | undefined {
	const session = header.session ?? header.starter;
	return isElsewhere(session, env) && twoHomes(env) ? session : undefined;
}

/** Names `session` in the record of the orchestrator's Task `task` as the one that has it. */
export function nameSession(root: string, task: string, session: HostSession, env: NodeJS.ProcessEnv): void {
	if (sameSession(readRecord(root, task, env)?.header.session, session)) return;
	changeRecord(root, task, env, `held by ${sessionWords(session)}`, (record) => record && { ...record, header: { ...record.header, session } });
}

/** Moves this session's line of work to the Task it wrote to; an orchestrator's stays on its own Task, and one that lost its line gets it back from a Task of its kind, whose record names this session then. A Task that the Operator took to another machine stays there, also when the session it had here still writes to it. */
export function markWork(env: NodeJS.ProcessEnv, root: string, task: string): void {
	if (isOrchestrator(env)) {
		const own = orchestratorTask(env);
		const record = readRecord(root, task, env);
		const isOwn = own ? own.record.id === task && own.repo === mainCheckout(root) : !!record?.header.parts;
		if (!isOwn) return;
		const session = hostSessionOf(env);
		if (session && !(record && heldElsewhere(record, env))) nameSession(root, task, session, env);
	}
	markLine(env, { task, repo: root });
}
