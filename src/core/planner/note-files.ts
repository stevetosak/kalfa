// Reading the files of Notes and topics in their places, in the new form and in
// the ones from before it (old-forms.ts): a home that was not moved has only
// those, and booster can still add a card to one that was.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { KalfaError } from '../errors.ts';
import { heldBeforeNotes } from '../memory/home.ts';
import { HOME_FORMAT } from '../memory/home-format.ts';
import { isOldNote } from '../memory/home-raise.ts';
import { type Note, parseObject, readNote, readTopic, type Topic, TOPIC_PREFIX, versionOf } from './note.ts';
import type { NotePlace } from './note-places.ts';
import { readCard, readItem, readOldTopic } from './old-forms.ts';

/** What a file holds, with its place. `version` names the text that the file has. */
export interface Kept<T extends Note | Topic> {
	value: T;
	version: string;
	place: NotePlace;
	path: string;
}

export interface NoteScan {
	notes: Kept<Note>[];
	topics: Kept<Topic>[];
	/** The files that cannot be read, which are left out; `id` is the one that the name gives. */
	faults: { id: string; path: string; why: string }[];
}

export const notePath = (place: NotePlace, id: string): string => join(place.dir, `${id}.json`);
export const topicPath = (place: NotePlace, id: string): string => join(place.dir, `${TOPIC_PREFIX}${id}.json`);

/** Reads the file of a Note, or of a topic by its name, in a folder for Notes, in either form. */
export function readNoteFile(source: string, path: string): { note: Note } | { topic: Topic } {
	const name = basename(path, '.json');
	const data = parseObject(source, path);
	const old = isOldNote(source);
	if (name.startsWith(TOPIC_PREFIX)) return { topic: (old ? readOldTopic : readTopic)(data, path, name.slice(TOPIC_PREFIX.length)) };
	return { note: (old ? readCard : readNote)(data, path, name) };
}

/** Checks a file of a folder for Notes, of a home with the number `format`. Where no Notes are written yet, one that does not say it is in the form of kalfa is booster's, which a sync carries without a look. */
export function checkNoteFile(source: string, path: string, format: number | undefined): void {
	if ((format ?? 0) >= HOME_FORMAT || !isOldNote(source)) readNoteFile(source, path);
}

/** The files of a folder with this ending. A name with a dot is one that its writer has not finished. */
const namesIn = (dir: string | undefined, ending: string): string[] => (dir !== undefined && existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(ending) && !name.startsWith('.')).sort() : []);

/** The files in the folder for Notes of a place: the Notes, and the topics. */
export const notePathsIn = ({ dir }: NotePlace): string[] => namesIn(dir, '.json').map((name) => join(dir, name));

/** The Notes and topics of these places. */
export function scanNotes(places: readonly NotePlace[]): NoteScan {
	const scan: NoteScan = { notes: [], topics: [], faults: [] };
	const read = (place: NotePlace, path: string, id: string, take: (source: string) => void) => {
		try {
			take(readFileSync(path, 'utf8'));
		} catch (error) {
			// An older booster removes a card without the home's lock.
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
			if (!(error instanceof KalfaError)) throw error;
			scan.faults.push({ id, path, why: error.message });
		}
	};
	for (const place of places) {
		for (const path of notePathsIn(place)) {
			read(place, path, basename(path, '.json'), (source) => {
				const file = readNoteFile(source, path);
				const kept = { version: versionOf(source), place, path };
				if ('note' in file) scan.notes.push({ ...kept, value: file.note });
				else scan.topics.push({ ...kept, value: file.topic });
			});
		}
		for (const name of namesIn(place.deferred, '.md')) {
			const path = join(place.deferred!, name);
			const id = basename(name, '.md');
			read(place, path, id, (source) => scan.notes.push({ value: readItem(source, path, id), version: versionOf(source), place, path }));
		}
	}
	return scan;
}

/** The form in which work is written in a home: 1 is that of the cards and deferred items, 2 the Note. */
export const formOf = (home: string): 1 | 2 => (heldBeforeNotes(home) ? 1 : 2);

/** Why no Note is written to a home now, with the way out; none when one can be. */
export function notesRefused(home: string): string | undefined {
	const held = heldBeforeNotes(home);
	if (!held) return undefined;
	const why = held.by === 'old work' ? 'its cards and deferred items are in the form from before the Notes, which only their move ends' : `the kalfa of ${held.names.join(', ')} did not say that it reads Notes: upgrade it there, then kalfa sync now there and here`;
	return `${home} takes no Notes yet: ${why}; until then booster and kalfa defer write there as before`;
}
