// Notes and topics in the files from before them (ADR 0006), for the proof of
// the move and for the way back. A Note with words becomes a card, one without a
// deferred item; what the old form has no field for goes along in it
// (old-extras.ts), so the next move loses nothing. Part 8 of the Plan takes this
// file away.
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { KalfaError } from '../errors.ts';
import { recordId } from '../memory/record.ts';
import { notePath, topicPath } from './note-files.ts';
import type { NotePlace } from './note-places.ts';
import { type BoosterBlock, isClosed, type Note, type Topic } from './note.ts';
import { EXTRAS_KEY, extrasOf, joinExtras, splitExtras } from './old-extras.ts';
import { BLOCK, readCard, readItem, readOldTopic } from './old-forms.ts';

type Fields = Record<string, unknown>;

export interface OldFile {
	path: string;
	text: string;
}

const said = (fields: Fields): Fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const jsonText = (data: Fields): string => `${JSON.stringify(data, undefined, 2)}\n`;

const isDay = (at: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(at);
const timeOf = (at: string): string => (isDay(at) ? `${at}T00:00:00Z` : at);
const dayOf = (at: string): string => at.slice(0, 10);

/** The card of a Note; `board` are the fields of booster's block that go back to their old places. */
function cardOf({ id, key, state, title, words, goal, doneWhen, topic, yours = [], task, ready, closed, made }: Note, board: Fields): Fields {
	const { project, taskProject, contexts, rank, local, pullRequest, mark, markRefused, sentBack, closed: how, joined, unknown } = board;
	const contextOf = (contexts ?? {}) as Record<string, string>;
	const theirs = [...yours.filter((part) => part !== 'kind'), ...(markRefused ? ['mark'] : [])];
	// Only a card has to have words: one that lies where no deferred item can says its title there.
	const notes = words ?? [{ text: title ?? id, written: timeOf(made.at) }];
	return said({
		...(unknown as Fields | undefined),
		schema: 1,
		id,
		key,
		project,
		machine: made.machine,
		column: isClosed(state) ? 'done' : state === 'ready' ? 'ready' : 'inbox',
		rank,
		approved: ready?.at,
		readyOn: ready ? ready.machine : (unknown as Fields | undefined)?.readyOn,
		notes: notes.map(({ text, written }) => said({ text, written, context: contextOf[written] })),
		title,
		goal,
		doneWhen,
		topic,
		later: state === 'deferred' || (unknown as Fields | undefined)?.later,
		mark,
		yours: theirs.length ? theirs : undefined,
		task: task && said({ key: task.key, project: taskProject, id: task.id }),
		sentBack,
		pullRequest,
		closed: closed && said({ how: 'hand', ...(how as Fields | undefined), at: timeOf(closed.at), result: closed.result }),
		joined,
		local,
	});
}

/** The header of the deferred item of a Note, in the order in which `kalfa defer` writes it. */
const headerOf = ({ state, title, words, id, condition, made, closed }: Note): Fields =>
	said({
		schema: 1,
		status: state === 'done' ? 'taken' : state === 'dropped' ? 'dropped' : 'open',
		summary: title?.trim() ?? (words?.[0]!.text.trim().split(/[\r\n]/, 1)[0] || id),
		created: dayOf(made.at),
		condition: condition?.trim(),
		closed: closed && dayOf(closed.at),
	});

const itemText = (header: Fields, body: string): string => `---\n${stringify(header).trimEnd()}\n---\n${body && `\n${body}\n`}`;

/** booster reads only a card with such an id. */
const CARD_ID = /^[0-9A-Za-z]+$/;

/** The block's fields go to the places of a card when they are of the form that a card gives; a later form of booster's goes along unread. */
function cardWithBoard(value: { booster?: BoosterBlock }, make: (board: Fields) => Fields, read: (card: Fields) => unknown): Fields {
	if (value.booster?.schema === BLOCK) {
		const card = make(value.booster);
		try {
			read(card);
			return card;
		} catch (error) {
			if (!(error instanceof KalfaError) && !(error instanceof TypeError)) throw error;
		}
	}
	return make({});
}

/** Refuses a file that would not say what the Note says. */
function proved<T extends Note | Topic>(file: OldFile, value: T, read: (text: string) => T): OldFile {
	if (!isDeepStrictEqual(read(file.text), value)) throw new KalfaError(`${file.path}: the old form cannot hold all of it`);
	return file;
}

/** The file of a Note in the old form. */
export function oldNoteFile(place: NotePlace, note: Note): OldFile {
	const { id } = note;
	const isItem = place.deferred !== undefined && recordId.safeParse(id).success && !(note.words && CARD_ID.test(id));
	if (isItem) {
		const path = join(place.deferred!, `${id}.md`);
		const header = headerOf(note);
		const body = note.body?.trim() ?? '';
		const extras = extrasOf(readItem(itemText(header, body), path, id), note);
		return proved({ path, text: itemText(header, joinExtras(body, extras)) }, note, (text) => readItem(text, path, id));
	}
	const path = notePath(place, id);
	const read = (card: Fields) => readCard(card, path, id);
	const card = cardWithBoard(note, (board) => cardOf(note, board), read);
	const extras = extrasOf(read(card), note);
	return proved({ path, text: jsonText(extras ? { ...card, [EXTRAS_KEY]: extras } : card) }, note, (text) => read(JSON.parse(text)));
}

/** The file of a topic in the old form. */
export function oldTopicFile(place: NotePlace, topic: Topic): OldFile {
	const { id, key, name, about, yours, made } = topic;
	const path = topicPath(place, id);
	const read = (data: Fields) => readOldTopic(data, path, id);
	const data = cardWithBoard(topic, ({ project, local, unknown }) => said({ ...(unknown as Fields | undefined), schema: 1, id, key, project, made, name, about, yours, local }), read);
	const extras = extrasOf(read(data), topic);
	return proved({ path, text: jsonText(extras ? { ...data, [EXTRAS_KEY]: extras } : data) }, topic, (text) => read(JSON.parse(text)));
}

/** What a file in the old form says, to compare two: the order of `yours` says nothing, and neither do the blanks around an item's body. The extras are left out: one that no longer counts does not come again. */
function saysOf(path: string, text: string): unknown {
	if (!path.endsWith('.md')) {
		const { [EXTRAS_KEY]: _, ...data } = JSON.parse(text) as Fields;
		return Array.isArray(data.yours) ? said({ ...data, yours: data.yours.length ? [...data.yours].sort() : undefined }) : data;
	}
	const [, header = '', body = ''] = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n')) ?? [];
	const fields = Object.entries(parse(header) as Fields).map(([name, value]) => [name, typeof value === 'string' ? value.trim() : value]);
	return { header: Object.fromEntries(fields), body: splitExtras(body.trim()).body };
}

/** The fields in which two files in the old form differ, by their names alone. */
export function differences(path: string, text: string, other: string): string[] {
	const [a, b] = [saysOf(path, text), saysOf(path, other)] as [Fields, Fields];
	return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => !isDeepStrictEqual(a[name], b[name]));
}
