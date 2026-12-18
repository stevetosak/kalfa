// The worktree of a Task, ready for its session: made or found by
// src/core/worktree.ts, then built as `kalfa setup build` does, so the harness finds
// the rules and skills of the repository as files at the start of the session and
// the session report has no need to carry them. Every command that starts a
// session in a Task's worktree gets it here. The build writes only files git
// ignores in that worktree, so the session finds no change it did not make, and
// nothing in the main checkout. A build that fails stops no start: the rules come
// in the session report then, and the note says why.
import type { Adapter } from '../adapters/adapter.ts';
import { moduleDirs } from '../core/module-dirs.ts';
import { loadProject } from '../core/project.ts';
import { type GitRun, prepareWorktree, type Worktree } from '../core/worktree.ts';
import { buildProject } from './commands/build.ts';

export interface TaskWorktreeDeps {
	adapters: ReadonlyMap<string, Adapter>;
	env: NodeJS.ProcessEnv;
	git?: GitRun;
}

/** Builds the checkout at `root` and says what came of it; nothing to say where there is no project file, since nothing is built there. */
export function buildNote(root: string, { adapters, env }: TaskWorktreeDeps): string | undefined {
	try {
		const project = loadProject(root);
		if (!project?.file) return undefined;
		const { changes } = buildProject(project, adapters, moduleDirs(env), env);
		return `kalfa setup build there: ${changes ? `${changes} change(s)` : 'nothing to change'}`;
	} catch (error) {
		// Whatever stops the build, the work can start without its files.
		return `kalfa setup build failed there, so the session start text carries the repository's rules: ${(error as Error).message}`;
	}
}

/** The worktree of the Task on `branch` (prepareWorktree), with the current rule files and skills of its repository. */
export function taskWorktree(main: string, branch: string, deps: TaskWorktreeDeps, base?: string): Worktree {
	const { path, note } = prepareWorktree(main, branch, deps.git, base);
	const built = buildNote(path, deps);
	return { path, note: built ? `${note}\n${built}` : note };
}
