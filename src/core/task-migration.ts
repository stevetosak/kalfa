// The move of a repository's Task Records, Checkpoints and Active days from its
// `.kalfa/` into its layer in the Memory home (ADR 0004): `kalfa planner task migrate`.
// The whole move is computed first and shown by --dry-run. It runs under the
// home's lock, which every write to the old place takes too, so it needs no
// session to end: a Section that closes while it runs waits, and goes to the
// new place. The order makes a stop at any point harmless: the backup; one
// commit in the home; the place written down, from which moment every command
// reads the home; the old files, each only while it is what the backup has. A
// run that finds a backup with no place written down takes that half back first
// (task-migration-back.ts) and starts anew.
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { checkoutDays, daysIn, daysText, layerDaysDir } from './active-days.ts';
import { ownersOf, readRegistry } from './agents.ts';
import { KalfaError } from './errors.ts';
import { dropEmptyFolders, filesBelow } from './files-below.ts';
import type { HostSession } from './host-session.ts';
import { machineName } from './machine-name.ts';
import { commitHome, homeProblems, type Layer, layerCheckpointsDir, layerTasksDir, projectKey, projectLayerOfKey } from './memory/home.ts';
import { homeOfKey, twoHomes, withHomesLock } from './memory/homes.ts';
import { mainCheckout, statePath } from './private-dir.ts';
import { type Backup, fromCheckout, hashOf, lastBackup, makeBackup, readBackup, RECORD_FOLDERS } from './task-backup.ts';
import { takeHomeBack } from './task-migration-back.ts';
import { parseRecord, type TaskHeader, withHeader, type WorkPart } from './task-record.ts';
import { allPlaces, archiveChange, checkOwnLayer, checkoutStore, copiesIn, isInCheckout, isLive, readPlace, type RecordsChange, tasksLayer, withTasksLock, writePlace } from './task-store.ts';

/** The texts of the request threads of a home's Agents in which a session without a machine gets the name `machine`, each with its line for the report; the agents Module knows them. */
export type NameThreadSessions = (home: string, agents: readonly string[], machine: string) => { path: string; text: string; line: string }[];

export interface TaskMove {
	layer: Layer;
	machine: string;
	change: RecordsChange;
	/** A line for each file, with what changes in it. */
	lines: string[];
	/** The files that leave, by their path in `.kalfa/`. */
	files: string[];
	records: number;
	checkpoints: number;
}

const RECORD = /^[^/]+\.md$/;
const CHECKPOINT = /^[^/]+\/[^/]+\.md$/;

const withNotes = (file: string, notes: readonly string[]) => (notes.length ? `${file}: ${notes.join('; ')}` : file);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What the move would do now; none for a repository that has no Task Record in its `.kalfa/`. It writes nothing, and throws what stops it. */
export function planMove(env: NodeJS.ProcessEnv, main: string, nameThreads: NameThreadSessions): TaskMove | undefined {
	const old = checkoutStore(main);
	const records = filesBelow(old.tasks).filter((file) => RECORD.test(file));
	if (!records.length) return undefined;
	const layer = tasksLayer(env, main);
	checkOwnLayer(env, main, layer.label);
	const problems = homeProblems(layer.home);
	if (problems.length) throw new KalfaError(problems.join('; '));
	const move: TaskMove = { layer, machine: machineName(env).name, change: { write: [], copy: [], remove: [] }, lines: [], files: [], records: records.length, checkpoints: 0 };
	const context = { env, main, key: layer.label, machine: move.machine };
	const ids = new Set(records.map((name) => name.slice(0, -'.md'.length)));

	for (const id of ids) addRecord(move, old.tasks, id, context);
	for (const file of filesBelow(old.checkpoints).filter((name) => CHECKPOINT.test(name))) addCheckpoint(move, old.checkpoints, file);
	addDays(move, main);
	addOthers(move, main);
	addCopies(move, copiesIn(layer).filter((id) => !ids.has(id)));
	for (const { path, text, line } of nameThreads(layer.home, ownersOf(readRegistry(layer.home), layer.label).map((agent) => agent.name), move.machine)) {
		move.change.write.push({ path, text });
		move.lines.push(line);
	}
	return move;
}

interface RecordContext {
	env: NodeJS.ProcessEnv;
	main: string;
	key: string;
	machine: string;
}

const OTHER_COPY = 'its copy in the Memory home has another text, and this one is taken';

/** A record without the day of its Cleanup: that line comes after the copy at the close, so almost every copy lacks it. */
const withoutReconciled = (text: string): string => text.replace(/^reconciled: .*\n/m, '');

function addRecord(move: TaskMove, dir: string, id: string, context: RecordContext): void {
	const from = join(dir, `${id}.md`);
	const text = readFileSync(from, 'utf8');
	const { header } = parseRecord(text, from, id);
	const { header: moved, notes } = movedHeader({ ...header, updated: statSync(from).mtime.toISOString() }, context);
	const path = join(layerTasksDir(move.layer), `${id}.md`);
	if (existsSync(path)) {
		const there = readFileSync(path, 'utf8');
		if (isLive(parseRecord(there, path, id))) throw new KalfaError(`Task '${id}' is in the Memory home already, from another checkout of ${context.key} (${path}); rename the file of one of the two first`);
		if (withoutReconciled(there) !== withoutReconciled(text)) notes.push(OTHER_COPY);
	}
	move.change.write.push({ path, text: withHeader(text, moved) });
	move.files.push(join('tasks', `${id}.md`));
	move.lines.push(withNotes(`tasks/${id}.md`, [header.status, ...notes]));
}

/** The header with this machine in the names of its sessions and with a part's repository by its project key. */
function movedHeader(header: TaskHeader, { env, main, key, machine }: RecordContext): { header: TaskHeader; notes: string[] } {
	const notes: string[] = [];
	const named = (session: HostSession | undefined, what: string): HostSession | undefined => {
		if (!session || session.machine) return session;
		notes.push(`${what} ${session.id} is on ${machine}`);
		return { ...session, machine };
	};
	const placed = (part: WorkPart): WorkPart => {
		if (!('task' in part) || !part.repo || part.project) return part;
		if (!existsSync(join(part.repo, '.git'))) {
			notes.push(`part ${part.task} keeps its folder ${part.repo}, where no repository is`);
			return part;
		}
		const repository = mainCheckout(part.repo);
		const project = repository === main ? key : projectKey(repository);
		notes.push(`part ${part.task} is in ${project === key ? 'this repository' : project}`);
		if (project === key) return { task: part.task };
		// Until that repository is moved too, its record is in the folder alone.
		return { task: part.task, project, ...(isInCheckout(env, repository) && { repo: part.repo }) };
	};
	const moved: TaskHeader = { ...header };
	if (header.starter) moved.starter = named(header.starter, 'its starter');
	if (header.session) moved.session = named(header.session, 'its session');
	if (header.parts) moved.parts = header.parts.map(placed);
	return { header: moved, notes };
}

function addCheckpoint(move: TaskMove, dir: string, file: string): void {
	const from = join(dir, file);
	const path = join(layerCheckpointsDir(move.layer), file);
	const differs = existsSync(path) && !readFileSync(path).equals(readFileSync(from));
	move.change.copy.push({ path, from });
	move.files.push(join('checkpoints', file));
	move.lines.push(withNotes(`checkpoints/${file}`, differs ? [OTHER_COPY] : []));
	move.checkpoints++;
}

/** What else is in the two folders stays there; one line for each folder of such files. */
function addOthers(move: TaskMove, main: string): void {
	const others = ['tasks', 'checkpoints'].flatMap((folder) => filesBelow(statePath(main, folder)).map((name) => join(folder, name))).filter((file) => !move.files.includes(file));
	for (const folder of new Set(others.map((file) => dirname(file)))) {
		const files = others.filter((file) => dirname(file) === folder);
		const [first] = files;
		move.lines.push(files.length === 1 ? `${first} stays: it is no Task Record and no Checkpoint` : `${folder}/ keeps ${files.length} other files, from ${basename(first!)}: they are no Task Records and no Checkpoints`);
	}
}

function addDays(move: TaskMove, main: string): void {
	const from = checkoutDays(main);
	if (!existsSync(from)) return;
	const days = daysIn(from);
	const path = join(layerDaysDir(move.layer), move.machine);
	if (days.length) move.change.write.push({ path, text: daysText([...daysIn(path), ...days]) });
	move.files.push('active-days');
	move.lines.push(`active-days: ${plural(days.length, 'day')}, to active-days/${move.machine}`);
}

/** The copies in the layer of closed records that the repository has no more: from now on the live ones are beside them, so they go to the archive. */
function addCopies(move: TaskMove, ids: readonly string[]): void {
	const { write, copy, remove } = archiveChange(move.layer, ids);
	move.change.write.push(...write);
	move.change.copy.push(...copy);
	move.change.remove.push(...remove);
	move.lines.push(...ids.map((id) => `in the Memory home, tasks/${id}.md: the copy of a closed Task that left this repository, to archive/tasks/`));
}

/** What a run did. */
export interface MoveResult {
	move: TaskMove;
	backup: Backup;
	/** Old files that changed while it ran, by their path in `.kalfa/`: they stay. */
	stayed: string[];
	/** The backup of an earlier run that stopped half-way, which was taken back first. */
	stopped?: Backup;
}

/** Moves them. None for a repository that has no Task Record in its `.kalfa/`. */
export function moveTasks(env: NodeJS.ProcessEnv, main: string, nameThreads: NameThreadSessions): MoveResult | undefined {
	return withTasksLock(env, main, () => {
		// Another run can have ended while this one waited.
		if (readPlace(env, main)) return undefined;
		const stopped = lastBackup(env, main);
		if (stopped) takeHomeBack(env, stopped);
		const move = planMove(env, main, nameThreads);
		if (!move) return undefined;
		const backup = backUp(env, main, move);
		commitHome(move.layer.home, move.change, `move the Task Records of ${move.layer.label} into the Memory home: ${plural(move.records, 'record')}, ${plural(move.checkpoints, 'Checkpoint')}`);
		writePlace(env, { checkout: main, key: move.layer.label, since: new Date().toISOString(), backup: backup.dir });
		return { move, backup, stayed: removeMoved(main, backup), stopped };
	});
}

function backUp(env: NodeJS.ProcessEnv, main: string, { layer, machine, change, files }: TaskMove): Backup {
	const inHome = (path: string) => relative(layer.home, path);
	const wrote = [...change.write.map(({ path, text }) => [inHome(path), hashOf(text)]), ...change.copy.map(({ path, from }) => [inHome(path), hashOf(readFileSync(from))])];
	// Everything the layer holds of Task Records, not only what changes: so the way back tells what came later.
	const there = RECORD_FOLDERS.flatMap((folder) => filesBelow(join(layer.dir, folder)).map((file) => inHome(join(layer.dir, folder, file))));
	const touched = Object.keys(Object.fromEntries(wrote)).filter((file) => existsSync(join(layer.home, file)));
	return makeBackup(
		env,
		{ checkout: main, key: layer.label, home: layer.home, machine, at: new Date().toISOString(), wrote: Object.fromEntries(wrote), removed: change.remove.map(inHome) },
		{ checkoutDir: statePath(main), checkout: files, home: [...new Set([...there, ...touched])] },
	);
}

/** Removes each old file that is what the backup has, and returns the others. */
function removeMoved(main: string, backup: Backup): string[] {
	const dir = statePath(main);
	return filesBelow(join(backup.dir, 'checkout')).filter((file) => {
		const path = join(dir, file);
		if (!existsSync(path)) return false;
		if (!readFileSync(path).equals(readFileSync(fromCheckout(backup, file)))) return true;
		rmSync(path);
		dropEmptyFolders(dir, dirname(path));
		return false;
	});
}

/** Ends a move that stopped after the place was written down: the old files are still there. Returns the ones that changed, which stay. */
export function finishMove(env: NodeJS.ProcessEnv, main: string): string[] {
	const dir = readPlace(env, main)?.backup;
	const backup = dir && readBackup(dir);
	return backup ? withTasksLock(env, main, () => removeMoved(main, backup)) : [];
}

/** The records and Checkpoints in the old place of a repository whose records are in the home: no command reads them. */
export const strayFiles = (main: string): string[] => ['tasks', 'checkpoints'].flatMap((folder) => filesBelow(statePath(main, folder)).map((file) => join(folder, file))).filter((file) => file.endsWith('.md'));

/** The move of a repository's records from the layer of its old project key to that of the one it has now. */
export interface LayerMove {
	from: Layer;
	to: Layer;
	/** Their files, by their path in either layer. */
	files: string[];
}

/** Whether the repository has another project key than its records are under: it got an origin, or another one. They are read where they are until they move. It writes nothing, and throws what stops the move. */
export function planLayerMove(env: NodeJS.ProcessEnv, main: string): LayerMove | undefined {
	const place = readPlace(env, main);
	const key = projectKey(main);
	if (!place || place.key === key) return undefined;
	const layerOf = (of: string) => projectLayerOfKey(homeOfKey(env, of), of);
	const move: LayerMove = { from: layerOf(place.key), to: layerOf(key), files: [] };
	move.files = RECORD_FOLDERS.flatMap((folder) => filesBelow(join(move.from.dir, folder)).map((file) => join(folder, file)));
	const other = allPlaces(env).find((one) => one.key === place.key && one.checkout !== main);
	if (other) throw new KalfaError(`${other.checkout} has its Task Records in the layer of ${place.key} too, so they stay there: nothing says which of the two a record belongs to`);
	const clash = move.files.filter((file) => {
		const there = join(move.to.dir, file);
		return existsSync(there) && !readFileSync(there).equals(readFileSync(join(move.from.dir, file)));
	});
	if (clash.length) throw new KalfaError(`the layer of ${key} already holds another text of ${clash.join(', ')}; rename the file of one of the two first`);
	return move;
}

/** Moves them: into the new layer first, so they are in one of the two at any time. */
export function moveLayer(env: NodeJS.ProcessEnv, main: string): LayerMove | undefined {
	const run = () => {
		const move = planLayerMove(env, main);
		if (!move) return undefined;
		const { from, to, files } = move;
		commitHome(to.home, { copy: files.map((file) => ({ path: join(to.dir, file), from: join(from.dir, file) })) }, `the Task Records of ${from.label} are those of ${to.label} now`);
		writePlace(env, { checkout: main, key: to.label, since: new Date().toISOString() });
		commitHome(from.home, { moved: files.map((file) => ({ path: join(from.dir, file), to: join(to.dir, file) })) }, `the Task Records of ${from.label} went to ${to.label}`);
		return move;
	};
	const homes = twoHomes(env);
	return homes ? withHomesLock(homes, run) : withTasksLock(env, main, run);
}
