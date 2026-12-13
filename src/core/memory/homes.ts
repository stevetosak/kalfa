// The Memory homes of this machine and which one a project's memory is in
// (ADR 0004): the one place that names a home from the environment. Everything
// else gets its home from a layer or from a session's place, so no read and no
// write can take the wrong one (test/homes.test.ts reads the sources for it).
import { join } from 'node:path';
import { machineDataDir } from '../machine-paths.ts';
import type { Project } from '../project.ts';
import { type Layer, personalLayer, projectKey, projectLayerOfKey } from './home.ts';

/** The Memory home of this machine. */
export function memoryHome(env: NodeJS.ProcessEnv = process.env): string {
	return join(machineDataDir(env), 'memory');
}

/** Where a session stands between the homes, by the project it runs in. */
export interface Place {
	/** The home that holds its project's layer, and the only one it writes to. */
	home: string;
	/** The homes it reads, the one whose Personal layer loads in every project first. */
	reads: readonly string[];
}

/** The place of a session in the project `key` (none outside a repository). */
export function placeOf(env: NodeJS.ProcessEnv, _key: string | undefined): Place {
	const home = memoryHome(env);
	return { home, reads: [home] };
}

/** The place of a session in `project`. */
export const placeOfProject = (env: NodeJS.ProcessEnv, project: Project | undefined): Place => placeOf(env, project && projectKey(project.root));

/** The layer of `project`, in the home it belongs to. */
export function projectLayer(env: NodeJS.ProcessEnv, project: Project): Layer {
	const key = projectKey(project.root);
	return projectLayerOfKey(placeOf(env, key).home, key);
}

/** The Personal layer that loads in every project, so the one whose rules are in the user's Instruction files. */
export const commonPersonalLayer = (env: NodeJS.ProcessEnv): Layer => personalLayer(memoryHome(env));
