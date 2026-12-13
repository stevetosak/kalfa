// Sharing a project (ADR 0004): its layer, its Agent and the threads whose two
// Agents are then both of Shared projects move from the Local home to the
// Shared one, in one commit on each side. The sync list names the project
// before anything moves, so a move that stops half-way leaves a project that is
// on the list with memory still in the Local home: its session start and `kalfa
// doctor` name that, and the same command finishes it. A file that is in both
// homes with another text stops the move; nothing joins two texts. On a machine
// that starts to sync the whole Personal layer moves with the listed projects.
import { existsSync, readdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ownersOf, type RegistryMove, readRegistry, registryMove, registryPath } from '../agents.ts';
import { KalfaError } from '../errors.ts';
import { commitHome, fileHistory, heldBefore, homeProblems, type Layer, type LayerName, personalLayer, projectLayerOfKey, recordPath } from './home.ts';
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

/** A layer that moves, with its files by their path in it. */
export interface SharedLayer {
	name: LayerName;
	label: string;
	/** Its folder, by its path in either home. */
	dir: string;
	files: string[];
}

/** What a move takes along. */
export interface Share {
	layers: SharedLayer[];
	registry?: RegistryMove;
	/** The files of the request threads, by their path in the home. */
	threads: string[];
	/** Those of all these files that the Shared home has, or had, with the same text: they only leave the Local one. */
	known: ReadonlySet<string>;
}

/** What is to move: the layers and the Agents of these projects, and the Personal layer too when the Shared home gets its first one. */
export interface ToShare {
	keys: readonly string[];
	personal?: boolean;
	/** The files of the threads that go with them. */
	threads: string[];
}

/** The files a move takes, by their path in either home. */
const movedFiles = ({ layers, threads }: Pick<Share, 'layers' | 'threads'>): string[] => [...layers.flatMap(({ dir, files }) => files.map((file) => join(dir, file))), ...threads];

/** Those that the Shared home has not yet. */
export const newFiles = (share: Share): string[] => movedFiles(share).filter((file) => !share.known.has(file));

/** What stops a move before it starts: a home that takes no write, and a file that the Shared home has with another text. */
function refuseClash(homes: TwoHomes, share: Share): void {
	const problems = [homes.shared, homes.local].flatMap((home) => homeProblems(home));
	if (problems.length) throw new KalfaError(`nothing was moved: ${problems.join('; ')}`);
	const clash = newFiles(share).filter((file) => existsSync(join(homes.shared, file)));
	if (clash.length) throw new KalfaError(`nothing was moved: the Shared home already holds another text of ${clash.join(', ')}; join the two texts by hand in one of the homes first`);
}

/**
 * Reads what moves from the Local home. A Shared home that has a Personal layer
 * takes no second one: the Personal layer of the Local home is then one of its
 * own, and only what a move that stopped half-way left of the first goes. Run it
 * under the locks of both homes when the move follows.
 */
export function planShare(homes: TwoHomes, { keys, personal = false, threads }: ToShare): Share {
	const movesPersonal = personal && !existsSync(personalLayer(homes.shared).dir);
	const layerOf = (layer: Layer): SharedLayer => ({ name: layer.name, label: layer.label, dir: relative(homes.local, layer.dir), files: filesBelow(layer.dir) });
	const layers = [...(personal ? [layerOf(personalLayer(homes.local))] : []), ...keys.map((key) => layerOf(projectLayerOfKey(homes.local, key)))];
	const known = heldBefore(homes.shared, movedFiles({ layers, threads }).map((file) => ({ path: file, from: join(homes.local, file) })));
	const moved = layers.map((layer) => (layer.name === 'personal' && !movesPersonal ? { ...layer, files: layer.files.filter((file) => known.has(join(layer.dir, file))) } : layer));
	const share: Share = { layers: moved.filter(({ files }) => files.length), registry: registryMove(homes, keys), threads, known };
	refuseClash(homes, share);
	return share;
}

export const isEmptyShare = ({ layers, registry, threads }: Share): boolean => !layers.length && !registry && !threads.length;

/** Brings it into the Shared home as one commit, with nothing of its history. */
export function copyToShared(homes: TwoHomes, share: Share, message: string): void {
	const copy = newFiles(share).map((file) => ({ path: join(homes.shared, file), from: join(homes.local, file) }));
	const registry = { path: registryPath(homes.shared), text: share.registry?.shared };
	const write = registry.text && !(existsSync(registry.path) && readFileSync(registry.path, 'utf8') === registry.text) ? [{ ...registry, text: registry.text }] : [];
	if (copy.length || write.length) commitHome(homes.shared, { copy, write }, message);
}

/** Takes it out of the Local home as one commit, so its history stays there. */
export function removeFromLocal(homes: TwoHomes, share: Share, what: string): void {
	const write = share.registry ? [{ path: registryPath(homes.local), text: share.registry.local }] : [];
	commitHome(homes.local, { remove: movedFiles(share).map((file) => join(homes.local, file)), write }, `${MOVED}${what}`);
	for (const { dir } of share.layers) removeEmptyDirs(join(homes.local, dir));
}

/** Moves it: into the Shared home first, so nothing is in neither home at any time. The caller holds the locks of both homes from the plan on. */
export function moveShare(homes: TwoHomes, share: Share, what: string): void {
	copyToShared(homes, share, `import ${what}`);
	removeFromLocal(homes, share, what);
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
