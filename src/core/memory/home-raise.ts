// Which number a write gives a Memory home (ADR 0006). The number that this
// kalfa knows and the one of a home are two things. With 7 the cards of booster
// and the deferred items become Notes, and only their move (`kalfa planner note
// migrate`) does that to a home that has some. So the first write of a newer
// kalfa raises a home only where nothing is in the old form, and one that other
// machines share only when each of them says in its ref that it knows the number.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { filesBelow } from '../files-below.ts';
import { BEFORE_NOTES, HOME_FORMAT, homeFormat, parseKnown } from './home-format.ts';

/** The refs of the machines in a home, as they were at the last fetch; the sync brings them (modules/sync/machines.ts). */
export const KNOWN_MACHINES = 'refs/remotes/kalfa/machines/';
/** The file with the format in such a ref. */
export const FORMAT_FILE = 'format.yaml';

/** The first `schema` of the file of a Note and of a topic; a card and a topic of booster have an older one. */
export const NOTE_SCHEMA = 2;

/** Whether a file of a folder for notes is in the form from before the Note. What cannot be read counts as one, since nobody can say what would be lost. */
export function isOldNote(text: string): boolean {
	try {
		const { schema } = JSON.parse(text) as { schema?: unknown };
		return typeof schema !== 'number' || schema < NOTE_SCHEMA;
	} catch {
		return true;
	}
}

/** A folder of a home that can hold work in the old form: booster's notes, or deferred items, which have no other form. */
export interface WorkFolder {
	dir: string;
	holds: 'notes' | 'deferred';
}

/** A file that a write brings into the home, and its text. */
export interface Brought {
	path: string;
	read(): string;
}

/** A name with a dot is a note that its writer has not finished. */
const isHidden = (path: string): boolean => basename(path).startsWith('.');

const isOldIn = ({ holds }: WorkFolder, path: string, read: () => string): boolean => !isHidden(path) && (holds === 'notes' ? isOldNote(read()) : path.endsWith('.md'));

/** The files of a folder in the old form, by their paths. booster can take one away at any time, since it holds no lock: one that is gone is no work. */
function* oldIn(folder: WorkFolder): Generator<string> {
	for (const name of filesBelow(folder.dir)) {
		const path = join(folder.dir, name);
		try {
			if (isOldIn(folder, name, () => readFileSync(path, 'utf8'))) yield path;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		}
	}
}

const holdsOld = (folder: WorkFolder): boolean => !oldIn(folder).next().done;

/** The files in the old form in a home where Notes are written: an older booster can add a card, and a sync can bring one. None where the old form is the one in use. */
export const strayOldFiles = (home: string, folders: readonly WorkFolder[]): string[] => ((homeFormat(home) ?? 0) < HOME_FORMAT ? [] : folders.flatMap((folder) => [...oldIn(folder)]));

const bringsOld = ({ path, read }: Brought): boolean => isOldIn({ dir: dirname(path), holds: basename(dirname(path)) === 'deferred' ? 'deferred' : 'notes' }, path, read);

const git = (home: string, ...args: string[]) => spawnSync('git', args, { cwd: home, encoding: 'utf8' });

/** The names of the machines that share this home, this one too, as they were at the last fetch; none in a home that is not there. */
export function knownMachineNames(home: string): string[] {
	if (!existsSync(home)) return [];
	const refs = git(home, 'for-each-ref', '--format=%(refname)', KNOWN_MACHINES);
	return refs.status === 0 ? refs.stdout.split('\n').filter(Boolean).map((ref) => ref.slice(KNOWN_MACHINES.length)) : [];
}

/** The machines that share this home and whose kalfa did not say that it knows HOME_FORMAT. This one counts too, with what it said last. */
export function machinesBehind(home: string): string[] {
	const isBehind = (name: string): boolean => {
		const file = git(home, 'cat-file', 'blob', `${KNOWN_MACHINES}${name}:${FORMAT_FILE}`);
		try {
			return file.status !== 0 || (parseKnown(file.stdout, FORMAT_FILE) ?? 0) < HOME_FORMAT;
		} catch {
			return true;
		}
	};
	return knownMachineNames(home).filter(isBehind);
}

/** Why a home stays at its number; none when a write gives it HOME_FORMAT. */
export type Held = { by: 'old work' } | { by: 'machines'; names: string[] };

/** What holds the number of `home` where it is. `folders` are all of it that can hold work in the old form; `brings` are the files that a write puts into such folders. */
export function heldBy(home: string, folders: readonly WorkFolder[], brings: readonly Brought[] = []): Held | undefined {
	if ((homeFormat(home) ?? 0) >= HOME_FORMAT) return undefined;
	if (folders.some(holdsOld) || brings.some(bringsOld)) return { by: 'old work' };
	const names = machinesBehind(home);
	return names.length ? { by: 'machines', names } : undefined;
}

/** The number that a write gives a home which `held` holds, or nothing. */
export const raisedTo = (held: Held | undefined): number => (held ? BEFORE_NOTES : HOME_FORMAT);
