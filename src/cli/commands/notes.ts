// `kalfa notes`: where booster keeps the Operator's notes, so that they travel
// with the memory of their project or stay with it (ADR 0004). It only names the
// folders; booster writes the files, and kalfa never reads them. It is a command
// of the Core, which places everything in one of the two homes, so it answers in
// a repository without a kalfa.yaml too.
import { resolve } from 'node:path';
import { KalfaError } from '../../core/errors.ts';
import { type Place, placeOf } from '../../core/memory/homes.ts';
import { isNotesLeftBehind, keyOfFolder, notesPlaceOf, type NotesPlace, placesWithNotes } from '../../core/memory/notes.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { jsonOption, notesPlaceJson, printJson } from '../json.ts';

/** A place, and the folder it was asked for. */
type Answer = NotesPlace & { folder?: string };

/** The place of each folder; one of a Local project is refused in a Shared one, which names nothing of the Local home. */
function placesOf(io: Io, here: Place, folders: readonly string[]): Answer[] {
	return folders.map((name) => {
		const folder = resolve(io.cwd, name);
		const place = notesPlaceOf(io.env, folder);
		if (here.kind === 'shared' && !place.shared) {
			throw new KalfaError(`${folder} is in no Shared project, and a session in one reads nothing of the Local home (ADR 0004): run this in that folder, or outside every repository`);
		}
		return { folder, ...place };
	});
}

function placeLine({ key, shared }: NotesPlace): string {
	if (key === undefined) return 'of no repository; they stay on this machine';
	return `${key}; ${shared ? 'in the Shared home, which every machine that syncs has' : 'they stay on this machine'}`;
}

export const notesCommand: Command = {
	summary: "Name the folder that holds a Project's notes, for booster, which writes them",
	usage: 'kalfa notes [<folder>… | --all] [--json]   (the place for the notes of the project in each folder, this one when none is given; --all: every place that holds notes)',
	async run(args, io) {
		const { values, positionals } = parseCommandArgs(args, { ...jsonOption, all: { type: 'boolean' } }, true);
		if (values.all && positionals.length) throw new UsageError('give folders or --all, not both');
		const here = placeOf(io.env, keyOfFolder(io.cwd));
		const places: Answer[] = values.all ? placesWithNotes(io.env, here) : placesOf(io, here, positionals.length ? positionals : ['.']);
		const problems = places.filter((place) => isNotesLeftBehind(io.env, place)).map(({ key }) => `${key} is on the sync list, but these notes are still in the Local home; run kalfa sync add in that repository`);
		if (values.json) {
			printJson(io, { places: places.map(notesPlaceJson), problems });
			return 0;
		}
		if (!places.length) io.out('no notes here');
		for (const place of places) io.out(`${place.dir}\n  ${placeLine(place)}`);
		for (const problem of problems) io.err(`kalfa: ${problem}`);
		return 0;
	},
};
