// The Memory homes of this machine and which one a project's memory is in
// (ADR 0004): the one place that names a home from the environment. Everything
// else gets its home from a layer or from a session's place, so no read and no
// write can take the wrong one (test/homes.test.ts reads the sources for it).
//
// Without a sync list there is one home. With one there are two: the Shared
// home holds the Personal layer and the layers of the projects on the list, the
// Local home every other layer and a Personal layer of its own. The home from
// before the list is the Local one, because its history never leaves the
// machine. A session in a Shared project reads the Shared home alone; one in a
// Local project, or outside every repository, reads both and writes to the
// Local home alone.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { KalfaError } from '../errors.ts';
import { machineDataDir } from '../machine-paths.ts';
import type { Project } from '../project.ts';
import { loadSettings } from '../settings.ts';
import { listShares } from '../sync-list.ts';
import { type Layer, personalLayer, projectKey, projectLayerOfKey } from './home.ts';
import { withHomeLock } from './home-lock.ts';

/** The home that every machine has: the only one without a sync list, the Local home with one. */
export function memoryHome(env: NodeJS.ProcessEnv = process.env): string {
	return join(machineDataDir(env), 'memory');
}

const sharedHome = (env: NodeJS.ProcessEnv): string => join(machineDataDir(env), 'memory-shared');

/** The two homes of a machine with a sync list. */
export interface TwoHomes {
	shared: string;
	local: string;
	/** The sync list that places each project in one of them. */
	list: readonly string[];
}

/**
 * Settings that cannot be read do not say which home a project is in. Where
 * there is a Shared home nothing is then read or written; where there is none,
 * nothing was ever shared, and the one home stays in use.
 */
function syncList(env: NodeJS.ProcessEnv): readonly string[] | undefined {
	try {
		return loadSettings(env)['sync-list'];
	} catch (error) {
		if (!(error instanceof KalfaError) || existsSync(sharedHome(env))) throw error;
		return undefined;
	}
}

/** The Shared and the Local home; none without a sync list. */
export function twoHomes(env: NodeJS.ProcessEnv): TwoHomes | undefined {
	const list = syncList(env);
	return list && { shared: sharedHome(env), local: memoryHome(env), list };
}

/** The two homes as they are, or will be, with the sync list `list`: for the command that starts them. */
export const homesWith = (env: NodeJS.ProcessEnv, list: readonly string[]): TwoHomes => ({ shared: sharedHome(env), local: memoryHome(env), list });

/** Whether the memory of the project `key` is in the Shared home. */
export function isShared(env: NodeJS.ProcessEnv, key: string): boolean {
	const homes = twoHomes(env);
	return !!homes && listShares(homes.list, key);
}

/** The home that holds the layer, the Agent and the threads of the project `key`. */
export function homeOfKey(env: NodeJS.ProcessEnv, key: string): string {
	const homes = twoHomes(env);
	return homes && listShares(homes.list, key) ? homes.shared : memoryHome(env);
}

/** Every home of this machine: the one there is, or the Shared one and the Local one. */
export function allHomes(env: NodeJS.ProcessEnv): readonly string[] {
	const homes = twoHomes(env);
	return homes ? [homes.shared, homes.local] : [memoryHome(env)];
}

/** Runs a change that reads every home of this machine and writes to one of them. */
export function withEveryHomeLocked<T>(env: NodeJS.ProcessEnv, change: () => T, ...sync: T extends PromiseLike<unknown> ? [never] : []): T {
	const homes = twoHomes(env);
	return homes ? withHomesLock<T>(homes, change, ...sync) : withHomeLock<T>(memoryHome(env), change, ...sync);
}

/** Runs a change of both homes under both locks, always taken in this order, so two such changes never wait for each other. */
export function withHomesLock<T>({ shared, local }: Pick<TwoHomes, 'shared' | 'local'>, change: () => T, ...sync: T extends PromiseLike<unknown> ? [never] : []): T {
	return withHomeLock<T>(shared, () => withHomeLock<T>(local, change, ...sync), ...sync);
}

/** Where a session stands between the homes, by the project it runs in. */
export interface Place {
	/** Whether its project is a Shared or a Local one; none on a machine with one home. A folder outside every repository counts as Local. */
	kind?: 'shared' | 'local';
	/** The home that holds its project's layer, and the only one it writes to. */
	home: string;
	/** The homes it reads; the last is `home`, the first the one whose Personal layer loads in every project. */
	reads: readonly string[];
}

/** The place of a session in the project `key` (none outside a repository). */
export function placeOf(env: NodeJS.ProcessEnv, key: string | undefined): Place {
	const homes = twoHomes(env);
	if (!homes) return { home: memoryHome(env), reads: [memoryHome(env)] };
	const { shared, local, list } = homes;
	if (key !== undefined && listShares(list, key)) return { kind: 'shared', home: shared, reads: [shared] };
	return { kind: 'local', home: local, reads: [shared, local] };
}

/** The place of a session in `project`. */
export const placeOfProject = (env: NodeJS.ProcessEnv, project: Project | undefined): Place => placeOf(env, project && projectKey(project.root));

/** Whether a session at `place` may read what the repository at `root` holds of its work: one in a Shared project reads nothing of a Local one. */
export const readsProjectAt = (env: NodeJS.ProcessEnv, place: Place, root: string): boolean => place.kind !== 'shared' || isShared(env, projectKey(root));

/** The layer of `project`, in the home it belongs to. */
export function projectLayer(env: NodeJS.ProcessEnv, project: Project): Layer {
	const key = projectKey(project.root);
	return projectLayerOfKey(homeOfKey(env, key), key);
}

/** The Personal layer that loads in every project, so the one whose rules are in the user's Instruction files. */
export const commonPersonalLayer = (env: NodeJS.ProcessEnv): Layer => personalLayer(twoHomes(env)?.shared ?? memoryHome(env));

const SHARED_PERSONAL_READ_ONLY =
	'the shared Personal layer is not changed from a Local project or from outside every repository (ADR 0004): run this in a Shared project, or write to the local Personal layer, which --layer personal names here';

/** The Personal layers a session at `place` sees; the last one is the one it writes to. */
export function personalLayers(place: Place): Layer[] {
	if (place.kind !== 'local') return [personalLayer(place.home)];
	return place.reads.map((home) => {
		const layer = personalLayer(home);
		return home === place.home ? { ...layer, label: 'local personal', local: true } : { ...layer, readOnly: SHARED_PERSONAL_READ_ONLY };
	});
}

/** The layer of an Agent in a folder that is not its repository: read from any home the session reads, written only in its own; none when it is in a home the session does not read. */
export function hostedLayerOf(env: NodeJS.ProcessEnv, place: Place, agent: string, store: string): Layer | undefined {
	const home = homeOfKey(env, store);
	if (!place.reads.includes(home)) return undefined;
	const layer: Layer = { ...projectLayerOfKey(home, store), agent };
	if (home === place.home) return layer;
	return {
		...layer,
		readOnly: `the layer of Agent ${agent} (${store}) is in the Shared home, and this folder counts as a Local project, so nothing is written there from here (ADR 0004): run this in that repository, or use --layer personal, which stays on this machine`,
	};
}
