// Where the Task Records and the Checkpoints of a repository live, and every
// read and write of a record there. They live in the project's layer in the
// Memory home (ADR 0004), open and closed ones in `tasks/` and `checkpoints/`,
// and the ones that left the Short-term window in the same two folders under
// `archive/`. Each write is a change of the home: under its lock from the read
// to the commit, so two changes of one record both stay.
// A repository whose records are still in `<repo>/.kalfa/` works there until
// `kalfa planner task migrate` moves them. Which of the two holds is written down, one
// file per main checkout in kalfa's data folder, and no folder that exists says
// it: a stray file in the old place turns no repository back. Without that file
// the old place holds while it has a record; a repository with no record yet
// starts in the home, and its first write puts the file down. It stays on this
// machine and out of the home, because a clone on another machine can still
// have records of its own.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { KalfaError } from './errors.ts';
import { machineDataDir } from './machine-paths.ts';
import { commitHome, type HomeChange, isProjectKey, type Layer, layerCheckpointsDir, layerTasksDir, projectKey, projectLayerOfKey } from './memory/home.ts';
import { changeWithin, LOCK_WAIT_MS } from './memory/home-lock.ts';
import { homeOfKey, type Place } from './memory/homes.ts';
import { mainCheckout, stateDir, statePath } from './private-dir.ts';
import { parseRecord, renderRecord, type TaskRecord, withHeader } from './task-record.ts';
import { readVersioned, type VersionedFormat } from './versioned-file.ts';
import { writeWholeLocked } from './whole-file.ts';

const placeSchema = z.strictObject({
	schema: z.literal(1),
	/** The main checkout it is about. */
	checkout: z.string().min(1),
	/** The project whose layer holds its Task Records: the key of the repository when this was written. A repository that gets another origin keeps them there until `kalfa planner task migrate`. */
	key: z.string().refine(isProjectKey, 'a project key, such as github.com/owner/repo'),
	since: z.iso.datetime(),
	/** The backup of the migration that moved them, by its folder; none for a repository that started in the home. */
	backup: z.string().min(1).optional(),
});
export type TaskPlace = Omit<z.infer<typeof placeSchema>, 'schema'>;
const placeFormat: VersionedFormat<z.infer<typeof placeSchema>> = { name: 'place of Task Records', current: 1, schema: placeSchema };

const placesDir = (env: NodeJS.ProcessEnv): string => join(machineDataDir(env), 'task-places');

/** The name of a main checkout in kalfa's data folder: readable, and its own for each path. */
export const checkoutTag = (main: string): string => `${basename(main).replace(/[^\w.-]+/g, '-')}-${createHash('sha256').update(main).digest('hex').slice(0, 12)}`;

const placePath = (env: NodeJS.ProcessEnv, main: string): string => join(placesDir(env), `${checkoutTag(main)}.yaml`);

/** Where the Task Records of the main checkout `main` are written down to be; none while nothing says so. */
export const readPlace = (env: NodeJS.ProcessEnv, main: string): TaskPlace | undefined => readVersioned(placePath(env, main), placeFormat);

/** Every place that is written down on this machine. */
export function allPlaces(env: NodeJS.ProcessEnv): TaskPlace[] {
	const dir = placesDir(env);
	const names = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.yaml')) : [];
	return names.sort().flatMap((name) => readVersioned(join(dir, name), placeFormat) ?? []);
}

/** Writes the place down in one step: a reader sees the old answer or the new one. Whoever calls it holds the lock of the home. */
export function writePlace(env: NodeJS.ProcessEnv, place: TaskPlace): void {
	writeWholeLocked(placePath(env, place.checkout), stringify({ schema: 1, ...place }));
}

export const removePlace = (env: NodeJS.ProcessEnv, main: string): void => rmSync(placePath(env, main), { force: true });

/** The folders that hold the Task Records and the Checkpoints of one repository. */
export interface TaskStore {
	/** Its main checkout. */
	main: string;
	/** The layer they are in; none while they are in the checkout's private folder. */
	layer?: Layer;
	tasks: string;
	/** One folder per Task. */
	checkpoints: string;
}

export const checkoutStore = (main: string): TaskStore => ({ main, tasks: statePath(main, 'tasks'), checkpoints: statePath(main, 'checkpoints') });
const layerStore = (main: string, layer: Layer): TaskStore => ({ main, layer, tasks: layerTasksDir(layer), checkpoints: layerCheckpointsDir(layer) });

/** The Markdown files of a folder, by name. */
export const markdownIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.md')).sort() : []);

/** The layer that holds the Task Records of the main checkout `main`, or will once they are moved. */
export function tasksLayer(env: NodeJS.ProcessEnv, main: string): Layer {
	const key = readPlace(env, main)?.key ?? projectKey(main);
	return projectLayerOfKey(homeOfKey(env, key), key);
}

/** Whether the records of the main checkout `main` are still in its private folder. */
export const isInCheckout = (env: NodeJS.ProcessEnv, main: string): boolean => !readPlace(env, main) && markdownIn(checkoutStore(main).tasks).length > 0;

/** Where the Task Records of the repository at `root` are now. */
export function taskStore(root: string, env: NodeJS.ProcessEnv): TaskStore {
	const main = mainCheckout(root);
	return isInCheckout(env, main) ? checkoutStore(main) : layerStore(main, tasksLayer(env, main));
}

/** Refuses a write to the Task Records of the repository at `root` from a session that does not write to their home: one in a Local project, or outside every repository, only reads the Shared one (ADR 0004). */
export function checkTaskHome(place: Place, root: string, env: NodeJS.ProcessEnv): void {
	const { home, label } = tasksLayer(env, mainCheckout(root));
	if (home !== place.home) throw new KalfaError(`the Task Records of ${label} are in another Memory home than the one this session writes to (ADR 0004): run this in that repository`);
}

/**
 * Runs a change of the repository's Task Records or Checkpoints under the lock
 * of their home, with the place as it is under that lock: a migration that ran
 * while the change waited has moved them, and a project that was shared
 * meanwhile has another home.
 */
export function changeStore<T>(root: string, env: NodeJS.ProcessEnv, change: (store: TaskStore) => T, wait = LOCK_WAIT_MS): T {
	const main = mainCheckout(root);
	return withTasksLock(
		env,
		main,
		() => {
			const store = taskStore(main, env);
			if (store.layer) start(env, main, store.layer);
			return change(store);
		},
		wait,
	);
}

/** Runs `change` under the lock of the home that has the Task Records of `main`, or will have them once they are moved. */
export function withTasksLock<T>(env: NodeJS.ProcessEnv, main: string, change: () => T, wait = LOCK_WAIT_MS): T {
	for (;;) {
		const { home } = tasksLayer(env, main);
		const done = changeWithin(home, wait, () => (tasksLayer(env, main).home === home ? { value: change() } : undefined));
		if (done) return done.value;
	}
}

/** Refuses the layer `key` for the Task Records of `main` when another repository of this machine has them there: two without a remote and with one folder name have one key, and would read and change each other's. */
export function checkOwnLayer(env: NodeJS.ProcessEnv, main: string, key: string): void {
	if (!key.startsWith('local/')) return;
	const other = allPlaces(env).find((place) => place.key === key && place.checkout !== main && existsSync(place.checkout));
	if (other) throw new KalfaError(`${main} and ${other.checkout} are two repositories without a remote and with one folder name, so both are ${key} in the Memory home, where the Task Records of the second one are: give this one an origin, or another folder name`);
}

/** Writes down, before the first write of a repository that has no Task Record yet, that its records are in the layer. Copies of closed records can be there already. */
function start(env: NodeJS.ProcessEnv, main: string, layer: Layer): void {
	if (readPlace(env, main)) return;
	checkOwnLayer(env, main, layer.label);
	const copies = copiesIn(layer);
	if (copies.length) commitHome(layer.home, archiveChange(layer, copies), `archive the copies of ${copies.length} closed Task Records (${layer.label})`);
	writePlace(env, { checkout: main, key: layer.label, since: new Date().toISOString() });
}

/** A record of the home has its time of writing in its header; a file of the layer's `tasks/` without one is the copy of a closed record whose repository had the record itself. */
export const isLive = (record: TaskRecord): boolean => record.header.updated !== undefined;

/** The folders of the records that left the Short-term window. */
export const archiveOf = (layer: Layer): { tasks: string; checkpoints: string } => ({ tasks: join(layer.dir, 'archive', 'tasks'), checkpoints: join(layer.dir, 'archive', 'checkpoints') });

const idOf = (name: string) => name.slice(0, -'.md'.length);

function readFile(dir: string, id: string): TaskRecord {
	const path = join(dir, `${id}.md`);
	return parseRecord(readFileSync(path, 'utf8'), path, id);
}

/** The ids of the copies of closed records in the layer, from before its records lived there. One that cannot be read stays where it is. */
export function copiesIn(layer: Layer): string[] {
	const dir = layerTasksDir(layer);
	return markdownIn(dir).map(idOf).filter((id) => {
		try {
			return !isLive(readFile(dir, id));
		} catch (error) {
			if (error instanceof KalfaError) return false;
			throw error;
		}
	});
}

/** A change of a layer's Task Records, by its files. */
export type RecordsChange = Required<Pick<HomeChange, 'write' | 'copy' | 'remove'>>;

/** The change that takes the records `ids` of the layer, with their Checkpoints, to its archive. A copy from before gets the time of its file, since a file's time does not go to another machine. */
export function archiveChange(layer: Layer, ids: readonly string[]): RecordsChange {
	const to = archiveOf(layer);
	const change: RecordsChange = { write: [], copy: [], remove: [] };
	for (const id of ids) {
		const record = readFile(layerTasksDir(layer), id);
		change.write.push({ path: join(to.tasks, `${id}.md`), text: withHeader(readFileSync(record.path, 'utf8'), { ...record.header, updated: lastWrite(record).toISOString() }) });
		change.remove.push(record.path);
		const checkpoints = join(layerCheckpointsDir(layer), id);
		for (const name of markdownIn(checkpoints)) {
			change.copy.push({ path: join(to.checkpoints, id, name), from: join(checkpoints, name) });
			change.remove.push(join(checkpoints, name));
		}
	}
	return change;
}

/** When the record was last written: what its header says, else the time of its file. */
export const lastWrite = ({ header, path }: TaskRecord): Date => (header.updated ? new Date(header.updated) : statSync(path).mtime);

function recordIn(store: TaskStore, id: string): TaskRecord | undefined {
	if (!existsSync(join(store.tasks, `${id}.md`))) return undefined;
	const record = readFile(store.tasks, id);
	return store.layer && !isLive(record) ? undefined : record;
}

export const readRecord = (root: string, id: string, env: NodeJS.ProcessEnv): TaskRecord | undefined => recordIn(taskStore(root, env), id);

/** The live record `id` in a layer that is known by its project alone, whether this machine has the repository or not. */
export const readRecordOf = (layer: Layer, id: string): TaskRecord | undefined => recordIn(layerStore('', layer), id);

export interface RecordScan {
	records: TaskRecord[];
	/** One message per file of the home that is not a Task Record this kalfa can read, such as one a newer kalfa wrote on another machine; it is left out. */
	problems: string[];
}

/** Every Task Record of the repository at `root` that has not left for the archive, by id. */
export function scanRecords(root: string, env: NodeJS.ProcessEnv): RecordScan {
	const { tasks, layer } = taskStore(root, env);
	const scan: RecordScan = { records: [], problems: [] };
	for (const id of markdownIn(tasks).map(idOf)) {
		try {
			const record = readFile(tasks, id);
			if (!layer || isLive(record)) scan.records.push(record);
		} catch (error) {
			if (!layer || !(error instanceof KalfaError)) throw error;
			scan.problems.push(error.message);
		}
	}
	return scan;
}

export const listRecords = (root: string, env: NodeJS.ProcessEnv): TaskRecord[] => scanRecords(root, env).records;

/**
 * Changes the Task Record `id`: `change` gets it as it is under the lock, none
 * when there is none, and gives it back as it has to be, or nothing to leave it.
 * `what` says in the home's history what was done. Returns the record as it is
 * then.
 */
export function changeRecord(root: string, id: string, env: NodeJS.ProcessEnv, what: string, change: (record: TaskRecord | undefined) => NewText): TaskRecord;
export function changeRecord(root: string, id: string, env: NodeJS.ProcessEnv, what: string, change: (record: TaskRecord | undefined) => NewText | undefined): TaskRecord | undefined;
export function changeRecord(root: string, id: string, env: NodeJS.ProcessEnv, what: string, change: (record: TaskRecord | undefined) => NewText | undefined): TaskRecord | undefined {
	return changeStore(root, env, (store) => {
		const before = recordIn(store, id);
		const next = change(before);
		return next === undefined || next === before ? before : write(store, next, what);
	});
}

/** A record as it is written; where, the store knows. */
type NewText = Omit<TaskRecord, 'path'>;

function write({ main, layer, tasks }: TaskStore, record: NewText, what: string): TaskRecord {
	const path = join(tasks, `${record.id}.md`);
	if (layer) {
		const written = { ...record, path, header: { ...record.header, updated: new Date().toISOString() } };
		commitHome(layer.home, { write: [{ path, text: renderRecord(written) }] }, `task ${record.id}: ${what} (${layer.label})`);
		return written;
	}
	stateDir(main);
	mkdirSync(tasks, { recursive: true });
	writeFileSync(path, renderRecord(record));
	return { ...record, path };
}
