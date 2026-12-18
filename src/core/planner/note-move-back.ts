// The way back of the move to Notes (ADR 0006): a Note that nobody changed since
// returns from the backup byte for byte; a changed or a new one is written in the
// old form, with what that form has no field for beside it (old-extras.ts). The
// number of the home returns to the one from before the Notes. Like the move it
// is one commit for each home, and one that was killed is finished by the next
// run, or undone by the next move. Part 8 of the Plan takes this file away.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { KalfaError } from '../errors.ts';
import { commitHome } from '../memory/home.ts';
import { BEFORE_NOTES, formatFile, homeFormat } from '../memory/home-format.ts';
import { copyOf, type MovedFile, type NoteBackup, openBackup, writeBackup } from './note-backup.ts';
import { blockedBy, checkSame, viewOf, type WorkFile, workOf } from './note-home.ts';
import { MachineNames, withMachines } from './note-machines.ts';
import { toldIn, underLocks } from './note-move.ts';
import { type Note, parseObject } from './note.ts';
import { type OldFile, oldNoteFile, oldTopicFile } from './old-forms-back.ts';
import { readCard, readItem } from './old-forms.ts';

export interface HomeBack {
	home: string;
	backup?: NoteBackup;
	/** Files that return as they were. */
	restored: { path: string; from: string }[];
	/** What changed since the move, or is new. */
	converted: OldFile[];
	/** The Notes whose file goes. */
	gone: string[];
	/** The work that the home holds, each piece once. */
	work: WorkFile[];
	/** The version of each Note that the run starts from. */
	versions: Record<string, string>;
}

/** Takes the work of these homes back into the form from before the Notes, or changes nothing and says why. A home that has that form already is left out. */
export function takeNotesBack(env: NodeJS.ProcessEnv, homes: readonly string[]): HomeBack[] {
	return underLocks(homes.filter((home) => existsSync(home)), () => {
		const open = homes.map((home) => openBackup(env, home));
		const names = new MachineNames(env, homes, toldIn(open));
		const problems: string[] = [];
		const backs = homes.flatMap((home, n) => ((homeFormat(home) ?? 0) > BEFORE_NOTES || open[n] ? [planHome(env, home, open[n], names, problems)] : []));
		problems.unshift(...backs.flatMap(({ home }) => blockedBy(home)));
		if (problems.length) throw new KalfaError(`nothing was taken back: ${problems.join('; ')}`);
		for (const back of backs) returnHome(env, back);
		return backs;
	});
}

function planHome(env: NodeJS.ProcessEnv, home: string, backup: NoteBackup | undefined, names: MachineNames, problems: string[]): HomeBack {
	const { files, faults } = workOf(env, home);
	problems.push(...faults);
	const back: HomeBack = { home, backup, restored: [], converted: [], gone: [], work: files, versions: {} };
	const without = (file: WorkFile) => (back.work = back.work.filter((one) => one !== file));
	for (const file of files.filter(({ isOld }) => !isOld)) {
		back.versions[file.inHome] = file.version;
		const before = backup?.files.find(({ note }) => note === file.inHome);
		try {
			const isUnchanged = before !== undefined && before.version === file.version;
			const old: OldFile = isUnchanged ? { path: join(home, before.old), text: readFileSync(copyOf(backup!, before), 'utf8') } : oldFormOf(file, names, before && file.note && machinesBefore(backup!, before));
			if (old.path !== file.path) back.gone.push(file.path);
			const there = old.path === file.path ? undefined : files.find(({ path }) => path === old.path);
			const last = there && whichLasts(backup, before, file, there, old);
			if (last === 'old') without(file);
			else {
				if (there) without(there);
				if (isUnchanged) back.restored.push({ path: old.path, from: copyOf(backup!, before) });
				else back.converted.push(old);
			}
		} catch (error) {
			if (!(error instanceof KalfaError)) throw error;
			problems.push(error.message);
		}
	}
	return back;
}

/** Of a Note and an item with one id, which a killed run left, the one that has the last word. */
function whichLasts(backup: NoteBackup | undefined, before: MovedFile | undefined, note: WorkFile, item: WorkFile, old: OldFile): 'old' | 'note' {
	// A killed way back had written the item, and nobody changed it since.
	if (item.text === old.text) return 'note';
	// `kalfa defer` changed it after that, and the Note is still the one that the way back started from.
	if (backup?.returning?.[note.inHome] === note.version) return 'old';
	// A killed move had not removed it yet.
	if (before && item.text === readFileSync(copyOf(backup!, before), 'utf8')) return 'note';
	throw new KalfaError(`the id ${note.note!.id} is there twice, and both changed: ${item.path}, ${note.path}; remove the one that is not right`);
}

/** The machines that the old file named, in booster's names. */
function machinesBefore(backup: NoteBackup, file: MovedFile): Pick<Note, 'made' | 'ready'> {
	const text = readFileSync(copyOf(backup, file), 'utf8');
	const id = file.note.split('/').at(-1)!.replace(/\.json$/, '');
	return file.old.endsWith('.md') ? readItem(text, file.old, id) : readCard(parseObject(text, file.old), file.old, id);
}

function oldFormOf({ place, path, note, topic }: WorkFile, names: MachineNames, before: Pick<Note, 'made' | 'ready'> | undefined): OldFile {
	if (!note) return oldTopicFile(place, topic!);
	const renamed = withMachines(note, (name, part) => names.toBoard(name, before?.[part]?.machine));
	const again = withMachines(renamed, (name) => names.ofBoard(name) ?? name);
	if (!isDeepStrictEqual(again, note)) throw new KalfaError(`${path}: its machine has no name that booster would know again`);
	return oldNoteFile(place, renamed);
}

function returnHome(env: NodeJS.ProcessEnv, { home, backup, restored, converted, gone, work, versions }: HomeBack): void {
	if (backup) writeBackup({ ...backup, state: 'returning', returning: { ...backup.returning, ...versions } });
	commitHome(home, { write: [...converted, formatFile(home, BEFORE_NOTES)], copy: restored.map(({ path, from }) => ({ path, from })), remove: gone }, `note migrate --back: ${restored.length} as before, ${converted.length} changed since`);
	checkSame(env, home, viewOf(work), `what the Notes were is in its history${backup ? `, and what they were made from in ${backup.dir}` : ''}`);
	if (backup) writeBackup({ ...backup, state: 'returned', returning: undefined });
}
