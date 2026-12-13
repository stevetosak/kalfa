// Sharing one project (ADR 0004): its layer, its Agent and the threads whose two
// Agents are then both of Shared projects move from the Local home to the
// Shared one, in one commit on each side. The sync list names the project
// before anything moves, so a move that stops half-way leaves a project that is
// on the list with memory still in the Local home: its session start and `kalfa
// doctor` name that, and the same command finishes it. A file that is in both
// homes with another text stops the move; nothing joins two texts.
import { existsSync, readdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ownersOf, type RegistryMove, readRegistry, registryMove, registryPath } from '../agents.ts';
import { KalfaError } from '../errors.ts';
import { commitHome, fileHistory, type HomeChange, homeProblems, type Layer, personalLayer, projectLayerOfKey, recordPath } from './home.ts';
import { isShared, type TwoHomes, twoHomes } from './homes.ts';

/** How the commit that takes a project out of the Local home starts; the history of a moved record goes on before it. */
const MOVED = 'moved to the Shared home: ';

/** Every file below `dir`, by its path from there. */
function filesBelow(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => relative(dir, join(entry.parentPath, entry.name)))
		.sort();
}

/** Whether the project `key` is on the sync list while its layer or its Agent is still in the Local home, where no session of it reads them. */
export function isLeftBehind(env: NodeJS.ProcessEnv, key: string): boolean {
	const homes = twoHomes(env);
	return !!homes && isShared(env, key) && (filesBelow(projectLayerOfKey(homes.local, key).dir).length > 0 || hasAgent(homes.local, key));
}

/** A registry that cannot be read has its own line in doctor, in the projects that may read it. */
function hasAgent(home: string, key: string): boolean {
	try {
		return ownersOf(readRegistry(home), key).length > 0;
	} catch (error) {
		if (error instanceof KalfaError) return false;
		throw error;
	}
}

/** Told on a machine whose list came before the Shared home's Personal layer: the rules that held in every project then hold in the Local ones alone. */
export const PERSONAL_LEFT_BEHIND = 'the Shared home has no Personal layer yet, so the personal rules and records of this machine hold in its Local projects alone';

/** Whether that is so: the Local home has a Personal layer and the Shared one has none. */
export function isPersonalLeftBehind(env: NodeJS.ProcessEnv): boolean {
	const homes = twoHomes(env);
	return !!homes && !existsSync(personalLayer(homes.shared).dir) && existsSync(personalLayer(homes.local).dir);
}

/** What a project's move takes along. */
export interface Share {
	key: string;
	/** The files of the layer, by their path in it. */
	layer: string[];
	registry?: RegistryMove;
	/** The files of its threads, by their path in the home. */
	threads: string[];
}

/** The files a move takes, by their path in either home. */
const movedFiles = ({ key, layer, threads }: Share): string[] => {
	const dir = relative('/', projectLayerOfKey('/', key).dir);
	return [...layer.map((file) => join(dir, file)), ...threads];
};

/** What stops a move before it starts: a home that takes no write, and a file that the Shared home has with another text. */
function refuseClash(homes: TwoHomes, share: Share): void {
	const problems = [homes.shared, homes.local].flatMap((home) => homeProblems(home));
	if (problems.length) throw new KalfaError(`nothing was moved: ${problems.join('; ')}`);
	const clash = movedFiles(share).filter((file) => {
		const there = join(homes.shared, file);
		return existsSync(there) && !readFileSync(there).equals(readFileSync(join(homes.local, file)));
	});
	if (clash.length) throw new KalfaError(`nothing was moved: the Shared home already holds another text of ${clash.join(', ')}; join the two texts by hand in one of the homes first`);
}

/** Reads what the project `key` has in the Local home; `threads` are the files of the threads that go with it. Run it under the locks of both homes when the move follows. */
export function planShare(homes: TwoHomes, key: string, threads: string[]): Share {
	const share: Share = { key, layer: filesBelow(projectLayerOfKey(homes.local, key).dir), registry: registryMove(homes, key), threads };
	refuseClash(homes, share);
	return share;
}

export const isEmptyShare = ({ layer, registry, threads }: Share): boolean => !layer.length && !registry && !threads.length;

/** Moves it: into the Shared home first, so nothing is in neither home at any time. The caller holds the locks of both homes from the plan on. */
export function moveShare(homes: TwoHomes, share: Share): void {
	const files = movedFiles(share);
	const { key, registry } = share;
	const into: HomeChange = { copy: files.map((file) => ({ path: join(homes.shared, file), from: join(homes.local, file) })), write: registry ? [{ path: registryPath(homes.shared), text: registry.shared }] : [] };
	commitHome(homes.shared, into, `import ${key}`);
	const out: HomeChange = { remove: files.map((file) => join(homes.local, file)), write: registry ? [{ path: registryPath(homes.local), text: registry.local }] : [] };
	commitHome(homes.local, out, `${MOVED}${key}`);
	removeEmptyDirs(projectLayerOfKey(homes.local, key).dir);
}

/** Git keeps no empty folder, but the list of layers would still find one. */
function removeEmptyDirs(dir: string): void {
	if (!existsSync(dir)) return;
	for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) removeEmptyDirs(join(dir, entry.name));
	if (!readdirSync(dir).length) rmdirSync(dir);
}

/**
 * The record's history, newest first. A record that came from the Local home
 * has its first part there: the commits of its own file up to the one that
 * moved it, and none after, since another record can have its place by now.
 */
export function recordHistory(env: NodeJS.ProcessEnv, layer: Layer, id: string): string[] {
	const path = recordPath(layer, id);
	const own = fileHistory(layer.home, path, id);
	const homes = twoHomes(env);
	if (!homes || layer.home !== homes.shared) return own;
	const before = fileHistory(homes.local, join(homes.local, relative(homes.shared, path)));
	const moved = before.findIndex((line) => line.slice(11).startsWith(MOVED));
	return moved < 0 ? own : [...own, ...before.slice(moved + 1)];
}
