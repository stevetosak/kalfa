// One Memory home as a whole, for the move to Notes and the way back (ADR 0006):
// each file that holds work in one of the two forms, what stands in the way, and
// what has to be the same before and after.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { KalfaError } from '../errors.ts';
import { filesBelow } from '../files-below.ts';
import { homeProblems } from '../memory/home.ts';
import { waitingMergeDir } from '../memory/home-conflict.ts';
import { isOldNote } from '../memory/home-raise.ts';
import { type Kept, scanNotes } from './note-files.ts';
import { type NotePlace, placesOfHome } from './note-places.ts';
import { NOTE_STATES, type Note, type NoteState, type Topic, versionOf } from './note.ts';

export interface WorkFile {
	place: NotePlace;
	path: string;
	/** Its path in the home. */
	inHome: string;
	text: string;
	version: string;
	/** Whether it is in the form from before the Notes. */
	isOld: boolean;
	/** One of the two. */
	note?: Note;
	topic?: Topic;
}

export interface HomeWork {
	files: WorkFile[];
	/** What cannot be read, one line each; a path and a field, never a text. */
	faults: string[];
}

/** Another program changed the work while a run read or moved it. */
export class WorkChanged extends KalfaError {}

const isHidden = (path: string): boolean => path.split('/').at(-1)!.startsWith('.');

/** The files in the folders of a place that are no Note, card, topic or deferred item by their names: nothing reads them, so nobody can say what would be lost. */
const strangers = ({ dir, deferred }: NotePlace): string[] => [
	...filesBelow(dir).filter((name) => !isHidden(name) && (dirname(name) !== '.' || extname(name) !== '.json')).map((name) => join(dir, name)),
	...(deferred === undefined ? [] : filesBelow(deferred).filter((name) => !isHidden(name) && extname(name) === '.md' && dirname(name) !== '.').map((name) => join(deferred, name))),
];

/** Reads all work of a home. */
export function workOf(env: NodeJS.ProcessEnv, home: string): HomeWork {
	if (!existsSync(home)) return { files: [], faults: [] };
	const places = placesOfHome(env, home);
	const { notes, topics, faults } = scanNotes(places);
	const fileOf = ({ place, path, version }: Kept<Note | Topic>): Omit<WorkFile, 'note' | 'topic'> => {
		const text = readUnchanged(path, version);
		return { place, path, inHome: relative(home, path), text, version, isOld: extname(path) === '.md' || isOldNote(text) };
	};
	return {
		files: [...notes.map((kept) => ({ ...fileOf(kept), note: kept.value })), ...topics.map((kept) => ({ ...fileOf(kept), topic: kept.value }))],
		faults: [...faults.map(({ why }) => why), ...places.flatMap(strangers).map((path) => `${path}: it is no card, topic, Note or deferred item`)],
	};
}

/** The text of a file that has to be the one read before: booster writes its cards without the home's lock. */
export function readUnchanged(path: string, version: string): string {
	const text = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
	if (text === undefined || versionOf(text) !== version) throw new WorkChanged(`${path} changed in this moment: run it again`);
	return text;
}

/** What stands in the way of every write to the home, or could bring the old files back. */
export function blockedBy(home: string): string[] {
	const waits = existsSync(join(waitingMergeDir(home), '.git'));
	return [...homeProblems(home).map((problem) => `${home}: ${problem}`), ...(waits ? [`${home}: a merge of the sync is not finished; finish it with kalfa sync now, or put it off with kalfa sync drop`] : [])];
}

/** What a move must not change, whatever the form. */
export interface WorkView {
	/** Each Note with its state, by place and id. */
	notes: string[];
	/** One hash over all words with their times. */
	words: string;
	/** Each topic with the Notes that name it. */
	topics: string[];
}

export function viewOf(files: readonly WorkFile[]): WorkView {
	const notes = files.flatMap(({ note, place }) => (note ? [{ note, place }] : [])).sort((a, b) => (a.note.id < b.note.id ? -1 : 1));
	const of = (id: string) => notes.flatMap(({ note }) => (note.topic === id ? [note.id] : []));
	return {
		notes: notes.map(({ note, place }) => `${place.dir} ${note.id} ${note.state}`),
		words: createHash('sha256').update(JSON.stringify(notes.map(({ note }) => [note.id, note.words ?? []]))).digest('hex'),
		topics: files.flatMap(({ topic, place }) => (topic ? [`${place.dir} ${topic.id}: ${of(topic.id).join(' ')}`] : [])).sort(),
	};
}

/** Refuses a home that does not hold the same work as before. */
export function checkSame(env: NodeJS.ProcessEnv, home: string, before: WorkView, help: string): void {
	const { files, faults } = workOf(env, home);
	const after = viewOf(files);
	const other = (['notes', 'words', 'topics'] as const).filter((part) => JSON.stringify(after[part]) !== JSON.stringify(before[part]));
	if (faults.length || other.length) throw new WorkChanged(`${home} does not hold the same work as before (${[...other, ...faults].join('; ')}): ${help}`);
}

export interface Counts {
	states: Record<NoteState, number>;
	notes: number;
	topics: number;
}

export function countsOf(files: readonly WorkFile[]): Counts {
	const notes = files.flatMap(({ note }) => note ?? []);
	const states = Object.fromEntries(NOTE_STATES.map((state) => [state, notes.filter((note) => note.state === state).length])) as Record<NoteState, number>;
	return { states, notes: notes.length, topics: files.length - notes.length };
}
