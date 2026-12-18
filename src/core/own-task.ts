// Which Task a session works on when no command names one. A session works in
// the checkout of its Task's branch, so the branch names the Task. Two kinds of
// session have a Task with a name and no branch (ADR 0005): an orchestrator,
// which changes no file, and a worker whose work has no file of the repository
// as its result (`kalfa agents worker --name`). They run in the main checkout beside
// other sessions, others of their own kind among them, so the branch there says
// nothing about their Task. Their line of work does (line-of-work.ts): the start
// writes it, it is kept by the host's id of the session, which a /clear and a
// Reset do not change, and it stays on the session's own Task whatever other Task
// the session writes to. The Task Record names that session too, for a program
// that has the record and looks for its session, as booster's view does.
import { type TaskRole, taskRoleOf } from './agents.ts';
import { currentBranch } from './git.ts';
import { type HostSession, hostSessionOf, isElsewhere, sameSession, sessionWords } from './host-session.ts';
import { type LineOfWork, markLine, readLine } from './line-of-work.ts';
import { twoHomes } from './memory/homes.ts';
import { mainCheckout } from './private-dir.ts';
import { samePath } from './same-path.ts';
import { type TaskRecord, taskIdOf } from './task-record.ts';
import { changeRecord, readRecord } from './task-store.ts';

export const isOrchestrator = (env: NodeJS.ProcessEnv): boolean => taskRoleOf(env) === 'orchestrator';

/** The role of the session that a Task with a name and no branch belongs to; none for a Task that has a branch, or that no other session started. */
export function namedRole({ header }: TaskRecord): TaskRole | undefined {
	if (header.parts) return 'orchestrator';
	return !header.branch && (header.starter || header.thread) ? 'worker' : undefined;
}

/** The record that a line of work names; one that is gone or cannot be read counts as none. */
export function lineRecord({ repo, task }: Pick<LineOfWork, 'repo' | 'task'>, env: NodeJS.ProcessEnv): TaskRecord | undefined {
	try {
		return readRecord(repo, task, env);
	} catch {
		return undefined;
	}
}

const lineOf = (env: NodeJS.ProcessEnv): LineOfWork | undefined => {
	const session = hostSessionOf(env);
	return session && readLine(env, session);
};

/** A Task with a name and no branch, and the main checkout its session works in. */
export interface NamedTask {
	record: TaskRecord;
	repo: string;
}

/** The named Task of the session this runs in, open or closed, in any folder; none when its line of work is gone or names another kind of Task. */
export function namedTask(env: NodeJS.ProcessEnv): NamedTask | undefined {
	const role = taskRoleOf(env);
	const line = role && lineOf(env);
	const record = line && lineRecord(line, env);
	return record && namedRole(record) === role ? { record, repo: mainCheckout(line.repo) } : undefined;
}

/** Whether the branch of a checkout says nothing about the Task of the session this runs in, since that has a name. */
export const hasNamedTask = (env: NodeJS.ProcessEnv): boolean => isOrchestrator(env) || !!namedTask(env);

/** Whether the branch at `root` may name the Task of a session with no named Task: never an orchestrator's, and in the main checkout none of a worker that has lost its line of work, since it can be one with a name. */
const mayHaveBranch = (root: string, env: NodeJS.ProcessEnv): boolean => {
	const role = taskRoleOf(env);
	return role === undefined || (role === 'worker' && (!!lineOf(env) || !samePath(root, mainCheckout(root))));
};

/** The id of the Task this session works on in the repository at `root`, whether its record exists or not; none on a detached HEAD, or where the session's Task has a name and is not here. */
export function ownTaskId(root: string, env: NodeJS.ProcessEnv): string | undefined {
	const own = namedTask(env);
	if (own) return own.repo === mainCheckout(root) ? own.record.id : undefined;
	const branch = mayHaveBranch(root, env) ? currentBranch(root) : undefined;
	return branch ? taskIdOf(branch) : undefined;
}

/** The open Task this session works on in the repository at `root`. */
export function ownOpenTask(root: string, env: NodeJS.ProcessEnv): TaskRecord | undefined {
	const id = ownTaskId(root, env);
	const record = id ? readRecord(root, id, env) : undefined;
	return record?.header.status === 'open' ? record : undefined;
}

/** The session on another machine that the record names for its Task: the one that has it, where it has a name, or the session that started its worker and gets the result. None on a machine that does not sync, which no such Task reaches. */
export function heldElsewhere({ header }: TaskRecord, env: NodeJS.ProcessEnv): (HostSession & { machine: string }) | undefined {
	const session = header.session ?? header.starter;
	return isElsewhere(session, env) && twoHomes(env) ? session : undefined;
}

/** Names `session` in the record of the named Task `task` as the one that has it. */
export function nameSession(root: string, task: string, session: HostSession, env: NodeJS.ProcessEnv): void {
	if (sameSession(readRecord(root, task, env)?.header.session, session)) return;
	changeRecord(root, task, env, `held by ${sessionWords(session)}`, (record) => record && { ...record, header: { ...record.header, session } });
}

/** Whether a session with no named Task works on `record` from now on, a Task it wrote to: an orchestrator lost its line, so only one of its kind can be its own, and a worker takes one with a name only when the record names it. */
function mayBecomeOwn(record: TaskRecord | undefined, env: NodeJS.ProcessEnv): boolean {
	const role = taskRoleOf(env);
	const isNamed = !!record && namedRole(record) === role;
	if (role === 'orchestrator') return isNamed;
	return role !== 'worker' || !isNamed || sameSession(record.header.session, hostSessionOf(env));
}

/** Moves this session's line of work to the Task it wrote to. That of a session with a named Task stays on this one, and a session that lost the line gets it back from its Task; the record names the session then. A Task that the Operator took to another machine stays there, also when the session it had here still writes to it. */
export function markWork(env: NodeJS.ProcessEnv, root: string, task: string): void {
	const own = namedTask(env);
	const record = readRecord(root, task, env);
	const isOwn = own ? own.record.id === task && own.repo === mainCheckout(root) : mayBecomeOwn(record, env);
	if (!isOwn) return;
	const role = taskRoleOf(env);
	const session = hostSessionOf(env);
	if (record && role && namedRole(record) === role && session && !heldElsewhere(record, env)) nameSession(root, task, session, env);
	markLine(env, { task, repo: root });
}
