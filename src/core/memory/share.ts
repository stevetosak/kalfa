// Sharing a project (ADR 0004): its layer, its Agent and the threads whose two
// Agents are then both of Shared projects move from the Local home to the
// Shared one, in one commit on each side. The sync list names the project
// before anything moves, so a move that stops half-way leaves a project that is
// on the list with memory still in the Local home: its session start and `kalfa
// setup doctor` name that, and the same command finishes it. A file that is in both
// homes with another text stops the move; nothing joins two texts. On a machine
// that starts to sync the whole Personal layer moves with the listed projects.
// One record can go alone, into the shared Personal layer (`kalfa memory promote`).
import { existsSync, readdirSync, readFileSync, rmdirSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { ownersOf, type RegistryMove, readRegistry, registryMove, registryPath } from '../agents.ts';
import { KalfaError } from '../errors.ts';
import { filesBelow } from '../files-below.ts';
import { commitHome, commitsOf, heldBefore, type HomeCommit, homeLog, homeProblems, isCopied, isNote, isUnfinishedNote, type Layer, type LayerName, NOTES_FOLDER, personalLayer, projectLayerOfKey, recordPath } from './home.ts';
import { isShared, type Place, type TwoHomes, twoHomes } from './homes.ts';

/** How the commit that takes a project, or one record, out of the Local home starts; the history of a moved record goes on before it. */
const MOVED = 'moved to the Shared home: ';

/** Every file of a layer, by its path from there; a note that its writer has not finished is none yet. */
const layerFiles = (layer: Layer): string[] => filesBelow(layer.dir).filter((path) => !isUnfinishedNote(path));

/** Whether the project `key` is on the sync list while its layer or its Agent is still in the Local home, where no session of it reads them. */
export function isLeftBehind(env: NodeJS.ProcessEnv, key: string): boolean {
	const homes = twoHomes(env);
	return !!homes && isShared(env, key) && (layerFiles(projectLayerOfKey(homes.local, key)).length > 0 || hasAgent(homes.local, key));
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

/** Refuses a move while one of the homes takes no write, so it never stops between the two for that. */
export function refuseBlockedHomes(homes: TwoHomes): void {
	const problems = [homes.shared, homes.local].flatMap((home) => homeProblems(home));
	if (problems.length) throw new KalfaError(`nothing was moved: ${problems.join('; ')}`);
}

/** What stops a move before it starts: a home that takes no write, and a file that the Shared home has with another text. */
function refuseClash(homes: TwoHomes, share: Share): void {
	refuseBlockedHomes(homes);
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
	const layerOf = (layer: Layer): SharedLayer => ({ name: layer.name, label: layer.label, dir: relative(homes.local, layer.dir), files: layerFiles(layer) });
	const layers = [...(personal ? [layerOf(personalLayer(homes.local))] : []), ...keys.map((key) => layerOf(projectLayerOfKey(homes.local, key)))];
	const known = heldBefore(homes.shared, movedFiles({ layers, threads }).map((file) => ({ path: file, from: join(homes.local, file) })));
	const moved = layers.map((layer) => (layer.name === 'personal' && !movesPersonal ? { ...layer, files: layer.files.filter((file) => known.has(join(layer.dir, file))) } : layer));
	const share: Share = { layers: moved.filter(({ files }) => files.length), registry: registryMove(homes, keys), threads, known };
	refuseClash(homes, share);
	return share;
}

/**
 * What a preview says of booster's cards and topics that would leave with each
 * project; nothing for a project without one. booster sorts the cards of all
 * Local projects in one run, so a word of another Local project can be in one of
 * these, and kalfa reads none of them: the Operator has to look.
 */
export function leavingNotes(home: string, { layers }: Pick<Share, 'layers'>): string[] {
	const found = layers.map(({ label, dir, files }) => ({ label, dir: join(home, dir, NOTES_FOLDER), count: files.filter(isNote).length })).filter(({ count }) => count);
	if (!found.length) return [];
	return [
		"Cards and topics of booster leave this machine too:",
		...found.map(({ label, dir, count }) => `  ${label}: ${count} ${count === 1 ? 'file' : 'files'} in ${dir}`),
		'Look at them in booster before --yes. Its sort reads all Local projects in one run, so a title, a goal or a topic can hold a word of another Local project; kalfa does not read them and cannot tell',
	];
}

export const isEmptyShare = ({ layers, registry, threads }: Share): boolean => !layers.length && !registry && !threads.length;

/** Brings it into the Shared home as one commit, with nothing of its history. */
export function copyToShared(homes: TwoHomes, share: Share, message: string): void {
	const copy = newFiles(share).map((file) => ({ path: join(homes.shared, file), from: join(homes.local, file) }));
	const registry = { path: registryPath(homes.shared), text: share.registry?.shared };
	const write = registry.text && !(existsSync(registry.path) && readFileSync(registry.path, 'utf8') === registry.text) ? [{ ...registry, text: registry.text }] : [];
	if (copy.length || write.length) commitHome(homes.shared, { copy, write }, message);
}

/**
 * Takes it out of the Local home as one commit, so its history stays there.
 * booster writes its notes without the locks, so one that changed after it was
 * copied stays in the Local home, where it counts as left behind. One whose text
 * the Shared home had before has nothing new, also when it is another there now.
 */
export function removeFromLocal(homes: TwoHomes, share: Share, what: string): void {
	const both = movedFiles(share).map((file) => ({ file, path: join(homes.local, file), to: join(homes.shared, file) }));
	const files = both.filter(({ file }) => !isNote(file));
	const notes = both.filter(({ file, path }) => isNote(file) && existsSync(path));
	const changedThere = notes.filter(({ path, to }) => !isCopied(path, to));
	const had = heldBefore(homes.shared, changedThere.map(({ file, path }) => ({ path: file, from: path })));
	const remove = [...files, ...changedThere.filter(({ file }) => had.has(file))].map(({ path }) => path);
	const write = share.registry ? [{ path: registryPath(homes.local), text: share.registry.local }] : [];
	commitHome(homes.local, { remove, moved: notes, write }, `${MOVED}${what}`);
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

/** Where a record of the Local home goes when it moves alone: the shared Personal layer. */
export const promotedPath = (homes: TwoHomes, id: string): string => recordPath(personalLayer(homes.shared), id);

/**
 * Moves one record, byte for byte: into the Shared home first, as a project.
 * `relinked` are the records that stay and name it, with their links put right.
 * The commit in the Shared home goes to every machine, so it does not say which
 * project the record is from. The caller holds the locks of both homes.
 */
export function moveRecord(homes: TwoHomes, from: Layer, id: string, relinked: { path: string; text: string }[]): void {
	const path = recordPath(from, id);
	commitHome(homes.shared, { copy: [{ path: promotedPath(homes, id), from: path }] }, `add ${id} (personal), from a Local home`);
	commitHome(homes.local, { write: relinked, remove: [path] }, `${MOVED}${id}`);
}

/**
 * The commits of the Local home that a record of the Shared home has from
 * before its move, newest first; none when it was always there. What another
 * record did at that path after the move is not among them. A record that moved
 * with its layer had the same path. One that moved alone can come from any
 * layer, and its lines name that layer, so only a session at a `place` that
 * reads the Local home gets them.
 */
function beforeMove(place: Place, homes: TwoHomes, layer: Layer, id: string): HomeCommit[] {
	const commits = homeLog(homes.local);
	const samePath = relative(homes.shared, recordPath(layer, id));
	const isAlone = ({ message }: HomeCommit) => layer.name === 'personal' && message === `${MOVED}${id}`;
	const at = commits.findIndex((commit) => isAlone(commit) || (commit.message.startsWith(MOVED) && commit.files.includes(samePath)));
	const move = commits[at];
	if (!move) return [];
	if (!isAlone(move)) return commitsOf(commits.slice(at + 1), samePath);
	const path = move.files.find((file) => basename(file) === `${id}.md`);
	return path && place.reads.includes(homes.local) ? commitsOf(commits.slice(at + 1), path, id) : [];
}

/** The record's history as a session at `place` sees it, newest first: one `date message` line per commit. */
export function recordHistory(env: NodeJS.ProcessEnv, place: Place, layer: Layer, id: string): string[] {
	const own = commitsOf(homeLog(layer.home), relative(layer.home, recordPath(layer, id)), id);
	const homes = twoHomes(env);
	const before = homes && layer.home === homes.shared ? beforeMove(place, homes, layer, id) : [];
	return [...own, ...before].map(({ line }) => line);
}
