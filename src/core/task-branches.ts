// The branches of the open Tasks against the ones of this machine (ADR 0004):
// the Task Record of a Shared project travels and its code does not, so a Task
// can be open here whose branch only another machine has, or one whose code
// only this machine has.
import { isShared } from './memory/homes.ts';
import { projectKey } from './memory/home.ts';
import { branchesOf, changedFiles, checkoutsByBranch, unpushedOn } from './git.ts';
import type { TaskRecord } from './task-record.ts';

/** What to say of the branch of each Task of `records` that is open and has none here, by the Task's id. Only in a Shared project, since the records of any other are written on this machine alone. */
export function missingBranches(records: readonly TaskRecord[], root: string, env: NodeJS.ProcessEnv): Map<string, string> {
	const open = records.filter(({ header }) => header.status === 'open' && header.branch);
	if (!open.length || !isShared(env, projectKey(root))) return new Map();
	const { here, origin } = branchesOf(root);
	return new Map(
		open
			.filter(({ header }) => !here.has(header.branch!))
			.map(({ id, header: { branch } }) => [id, origin.has(branch!) ? `the branch ${branch} is on origin and not on this machine` : `the branch ${branch} is not on this machine, nor on origin as of the last fetch`]),
	);
}

/** An open Task with code that is on this machine alone. */
export interface UnfinishedTask {
	id: string;
	branch: string;
	/** The commits of its branch that no remote has. */
	commits: number;
	/** The changed and new files of the checkout on its branch, and where that is. */
	files: number;
	path?: string;
}

/** The open Tasks of `records` with code that only the repository at `root` has. */
export function unfinishedTasks(records: readonly TaskRecord[], root: string): UnfinishedTask[] {
	const { here } = branchesOf(root);
	const checkouts = checkoutsByBranch(root);
	return records.flatMap(({ id, header: { status, branch } }) => {
		if (status !== 'open' || !branch || !here.has(branch)) return [];
		const path = checkouts.get(branch);
		const task = { id, branch, commits: unpushedOn(root, branch), files: path ? changedFiles(path) : 0, path };
		return task.commits || task.files ? [task] : [];
	});
}
