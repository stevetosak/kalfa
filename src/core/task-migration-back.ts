// The way back of `kalfa planner task migrate` (task-migration.ts), with its backup.
// What nobody changed since the move goes back byte for byte, in `.kalfa/` and
// in the home; what was written since goes back as it is now, so no Section is
// lost. The order is the other way round: the files of the checkout, then the
// place, from which moment every command works in `.kalfa/` again, then the
// home. A way back that stopped before its end ends with the next run.
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { daysIn, daysText } from './active-days.ts';
import { KalfaError } from './errors.ts';
import { filesBelow } from './files-below.ts';
import { commitHome, homeProblems, type Layer, projectLayerOfKey } from './memory/home.ts';
import { isShared } from './memory/homes.ts';
import { stateDir, statePath } from './private-dir.ts';
import { type Backup, fromCheckout, fromHome, isAsWritten, lastBackup, markUndone, readBackup, RECORD_FOLDERS } from './task-backup.ts';
import { parseRecord, withHeader } from './task-record.ts';
import { allPlaces, isLive, lastWrite, readPlace, readRecordOf, removePlace, withTasksLock } from './task-store.ts';
import { timeOf, writeWholeLocked } from './whole-file.ts';

/** A file as it goes back into `.kalfa/`. */
interface FileBack {
	file: string;
	bytes: Buffer;
	/** Its time, in seconds. */
	at: number;
	/** It changed since the move, or it is new. */
	later: boolean;
}

export interface WayBack {
	backup: Backup;
	files: FileBack[];
}

const layerOf = ({ home, key }: Backup): Layer => projectLayerOfKey(home, key);

/** What the way back would do now, for a repository whose records the move took to the home. It writes nothing, and throws what stops it. */
export function planBack(env: NodeJS.ProcessEnv, main: string): WayBack {
	const place = readPlace(env, main);
	if (place && !place.backup) throw new KalfaError(`no backup belongs to the Task Records of ${place.key}: they started in the Memory home, or went to another project key since, so there is no way back`);
	const backup = place?.backup ? readBackup(place.backup) : lastBackup(env, main);
	if (!backup) throw new KalfaError(place?.backup ? `the backup ${place.backup} is gone, so the Task Records stay in the Memory home` : `no move of the Task Records of ${main} to take back`);
	const problems = homeProblems(backup.home);
	if (problems.length) throw new KalfaError(problems.join('; '));
	// Without the place the files are back already, or never left: only the home is left to do.
	if (!place) return { backup, files: [] };
	if (isShared(env, place.key)) throw new KalfaError(`${place.key} is a Shared project now, so its Task Records stay in the Shared home: in .kalfa/ they would be on this machine alone`);
	const other = othersOf(env, backup)[0];
	if (other) throw new KalfaError(`${other} has its Task Records in the layer of ${place.key} too, so they stay there: nothing says which of the two a record belongs to`);
	const files = filesBack(main, backup);
	const inTheWay = files.filter(({ file, bytes }) => isOther(main, backup, file, bytes)).map(({ file }) => statePath(main, file));
	if (inTheWay.length) throw new KalfaError(`a file is in the way, with another text than the one that goes back there: ${inTheWay.join(', ')}; move it away first`);
	return { backup, files };
}

/** The other checkouts of this machine with records in the same layer. */
const othersOf = (env: NodeJS.ProcessEnv, { key, checkout }: Backup): string[] => allPlaces(env).filter((place) => place.key === key && place.checkout !== checkout).map((place) => place.checkout);

/** Whether the old place has something else than what goes there, or than what the move left there. */
function isOther(main: string, backup: Backup, file: string, bytes: Buffer): boolean {
	const path = statePath(main, file);
	if (!existsSync(path)) return false;
	const there = readFileSync(path);
	const before = fromCheckout(backup, file);
	return !there.equals(bytes) && !(existsSync(before) && there.equals(readFileSync(before)));
}

function filesBack(main: string, backup: Backup): FileBack[] {
	const layer = layerOf(backup);
	const inHome = (file: string) => relative(backup.home, join(layer.dir, file));
	const below = (folder: string) => filesBelow(join(layer.dir, folder)).map((file) => join(folder, file));
	/** The file as it was, when nobody changed it since. */
	const asItWas = (file: string, home = inHome(file)): FileBack | undefined => {
		const from = fromCheckout(backup, file);
		return existsSync(from) && isAsWritten(backup, home) ? { file, bytes: readFileSync(from), at: timeOf(from), later: false } : undefined;
	};
	/** A file that was in the layer before the move, and that the move did not write: the copy of a record that had left. */
	const wasThere = (file: string) => existsSync(fromHome(backup, inHome(file))) && !Object.hasOwn(backup.wrote, inHome(file));

	const records = below('tasks').filter((file) => file.endsWith('.md')).flatMap((file): FileBack[] => {
		const path = join(layer.dir, file);
		const text = readFileSync(path, 'utf8');
		const record = parseRecord(text, path, file.slice('tasks/'.length, -'.md'.length));
		if (!isLive(record)) return [];
		return [asItWas(file) ?? { file, bytes: Buffer.from(withHeader(text, { ...record.header, updated: undefined })), at: lastWrite(record).getTime() / 1000, later: true }];
	});
	const checkpoints = below('checkpoints')
		.filter((file) => !wasThere(file))
		.map((file) => asItWas(file) ?? { file, bytes: readFileSync(join(layer.dir, file)), at: timeOf(join(layer.dir, file)), later: true });
	return [...records, ...checkpoints, ...daysBack(main, backup, below('active-days').filter((file) => !wasThere(file)), asItWas, inHome)];
}

/** The days of the checkout, with the ones that were recorded since. */
function daysBack(main: string, backup: Backup, files: readonly string[], asItWas: (file: string, home: string) => FileBack | undefined, inHome: (file: string) => string): FileBack[] {
	const file = 'active-days';
	const own = inHome(join(file, backup.machine));
	const others = files.filter((f) => inHome(f) !== own);
	const before = others.length ? undefined : asItWas(file, own);
	if (before) return [before];
	const days = files.flatMap((f) => daysIn(join(layerOf(backup).dir, f)));
	const old = fromCheckout(backup, file);
	const text = existsSync(old) ? readFileSync(old, 'utf8') : '';
	const later = [...days, ...daysIn(statePath(main, file))].filter((day) => !text.includes(day));
	if (!text && !later.length) return [];
	return [{ file, bytes: Buffer.from(later.length ? `${text}${daysText(later)}` : text), at: later.length || !existsSync(old) ? Date.now() / 1000 : timeOf(old), later: later.length > 0 }];
}

/** Takes the records back to `.kalfa/`. */
export function takeBack(env: NodeJS.ProcessEnv, main: string): WayBack {
	return withTasksLock(env, main, () => {
		const back = planBack(env, main);
		if (back.files.length) stateDir(main);
		for (const { file, bytes, at } of back.files) writeWholeLocked(statePath(main, file), bytes, at);
		removePlace(env, main);
		takeHomeBack(env, back.backup);
		return back;
	});
}

/**
 * Takes the home back to what it was before the move, and marks the backup. A
 * file that nobody changed since gets its text of then. One that was written
 * since is in `.kalfa/` by now and leaves the home, but for the records that
 * left the Short-term window since: their copies stay in the layer, where the
 * archive of a repository with its own records is. Whoever calls it holds the
 * lock of the Task Records.
 */
export function takeHomeBack(env: NodeJS.ProcessEnv, backup: Backup): void {
	const layer = layerOf(backup);
	const write = new Map<string, string>();
	const copy = new Map<string, string>();
	const remove = new Set<string>();
	const restore = (file: string) => {
		if (existsSync(fromHome(backup, file))) copy.set(file, fromHome(backup, file));
		else remove.add(file);
	};
	for (const file of Object.keys(backup.wrote)) if (isAsWritten(backup, file)) restore(file);
	for (const file of backup.removed) if (!existsSync(join(backup.home, file))) restore(file);
	// Another checkout of the project can have records in the layer, which are no part of this move.
	if (!othersOf(env, backup).length) {
		for (const file of laterFiles(backup, layer)) {
			const [folder, ...rest] = relative(layer.dir, join(backup.home, file)).split('/');
			if (folder !== 'archive') {
				restore(file);
				continue;
			}
			const to = relative(backup.home, join(layer.dir, ...rest));
			const path = join(backup.home, file);
			copy.delete(to);
			if (rest[0] === 'tasks') write.set(to, withoutTime(path));
			else copy.set(to, path);
			remove.add(file);
		}
	}
	const at = (file: string) => join(backup.home, file);
	commitHome(
		backup.home,
		{
			write: [...write].map(([file, text]) => ({ path: at(file), text })),
			copy: [...copy].map(([file, from]) => ({ path: at(file), from })),
			remove: [...remove].filter((file) => !write.has(file) && !copy.has(file)).map(at),
		},
		`take the Task Records of ${layer.label} back out of the Memory home`,
	);
	markUndone(backup);
}

/**
 * The files of the layer's live records, its archive and its Active days that
 * were written after the move, by their path in the home. The copy of a closed
 * record and its Checkpoints are none: after a run that stopped, the repository
 * went on with its own records, and the copy can be all that is left of one.
 */
function laterFiles(backup: Backup, layer: Layer): string[] {
	const isLater = (file: string) => (Object.hasOwn(backup.wrote, file) ? !isAsWritten(backup, file) : !existsSync(fromHome(backup, file)));
	const inHome = (file: string) => relative(backup.home, join(layer.dir, file));
	return RECORD_FOLDERS.flatMap((folder) => filesBelow(join(layer.dir, folder)).map((file) => ({ folder, file })))
		.filter(({ folder, file }) => isLater(inHome(join(folder, file))))
		.filter(({ folder, file }) => (folder !== 'tasks' && folder !== 'checkpoints') || readRecordOf(layer, file.split('/')[0]!.replace(/\.md$/, '')))
		.map(({ folder, file }) => inHome(join(folder, file)));
}

/** The text of an archived record as a repository with its own records has it in the layer. */
function withoutTime(path: string): string {
	const text = readFileSync(path, 'utf8');
	const { header } = parseRecord(text, path, '');
	return withHeader(text, { ...header, updated: undefined });
}
