// A Note (ADR 0006): one piece of work that the Operator or an agent wrote down
// and that is no Task yet; and a topic, which groups some of them. Each is one
// JSON file in the folder `notes/` of its layer. A file has one field per line
// and always the same order, so git joins two changes of fields that do not
// touch each other.
//
// Times are text here and go through unchanged: booster finds what it keeps of a
// Note by exactly that text, and has nine digits behind the second, which a Date
// would cut to three. So does the block `booster`, which kalfa never reads.
//
// A message about a file names its path and its fields, never what it says.
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { KalfaError } from '../errors.ts';
import { isProjectKey } from '../memory/home.ts';
import { NOTE_SCHEMA } from '../memory/home-raise.ts';
import { oneLine } from '../one-line.ts';
import { workKind } from '../work-kind.ts';

export const NOTE_STATES = ['inbox', 'deferred', 'ready', 'done', 'dropped'] as const;
export type NoteState = (typeof NOTE_STATES)[number];

/** Whether work in this state is over. */
export const isClosed = (state: NoteState): boolean => state === 'done' || state === 'dropped';

/** What of a Note the Operator can have given it themselves; `place` is its topic and whether it is deferred. */
export const NOTE_PARTS = ['title', 'goal', 'doneWhen', 'kind', 'place'] as const;
export type NotePart = (typeof NOTE_PARTS)[number];
export const TOPIC_PARTS = ['name', 'about'] as const;
export type TopicPart = (typeof TOPIC_PARTS)[number];

/** What the name of a topic's file starts with, so no Note has such an id. */
export const TOPIC_PREFIX = 'topic-';

/** A new Note has eight hexadecimal digits; a card can have other letters, and a deferred item has words. */
const plainId = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z-]{0,79}$/, 'an id is letters, digits and dashes (at most 80)');
export const noteId = plainId.refine((id) => !id.startsWith(TOPIC_PREFIX), `an id does not start with ${TOPIC_PREFIX}`);
export const topicId = plainId;
/** An id that two machines do not make twice, and that does not give the title away. */
export const newNoteId = (): string => randomBytes(4).toString('hex');

export const noteTime = z.iso.datetime({ offset: true, error: 'a time is ISO 8601 with its zone' });
/** A machine by the name it had for whoever wrote it: booster took the one of the host, also where the settings of kalfa have another. */
const machine = z.string().min(1);
/** A day stays a day: a deferred item has no more. */
const dayOrTime = z.union([z.iso.date(), noteTime], { error: 'a day or a time in ISO 8601' });

const text = z.string().refine((s) => s.trim() !== '', 'it is empty');
export const line = text.refine((s) => !/[\r\n]/.test(s), 'it is one line');
export const longText = text;
export const projectKeyField = z.string().refine(isProjectKey, 'a project is named by its key, such as github.com/owner/repo');

export const taskField = z.strictObject({
	id: z.string().min(1),
	/** The project of the Task, where it is another one than the Note's. */
	key: projectKeyField.optional(),
});

/** Fields for the board alone; the number is of their form, which booster changes without a release of kalfa. */
export const boosterBlock = z.looseObject({ schema: z.int().min(1) });
export type BoosterBlock = z.infer<typeof boosterBlock>;

const distinct = (list: readonly string[]): boolean => new Set(list).size === list.length;
const partsOf = <T extends readonly [string, ...string[]]>(parts: T) => z.array(z.enum(parts)).min(1).refine(distinct, 'a part is there twice');
export const noteParts = partsOf(NOTE_PARTS);
export const topicParts = partsOf(TOPIC_PARTS);

const noteSchema = z
	.strictObject({
		schema: z.literal(NOTE_SCHEMA),
		id: noteId,
		/** The project it is of, only where its folder does not say it. */
		key: projectKeyField.optional(),
		state: z.enum(NOTE_STATES),
		title: line.optional(),
		/** The Operator's own words, the newest first: never an agent's to write. */
		words: z.array(z.strictObject({ text, written: noteTime })).min(1).optional(),
		/** What an agent wrote beside them; Markdown. */
		body: longText.optional(),
		goal: longText.optional(),
		doneWhen: longText.optional(),
		kind: workKind.optional(),
		/** The id of its topic. */
		topic: topicId.optional(),
		/** What brings a deferred Note back. Only a condition to report: it never starts the work. */
		condition: line.optional(),
		yours: noteParts.optional(),
		/** The Task that it became. */
		task: taskField.optional(),
		/** The Operator's yes; the machine where they gave it is the one that starts the work. */
		ready: z.strictObject({ at: noteTime, machine: machine.optional() }).optional(),
		closed: z.strictObject({ at: dayOrTime, result: longText.optional() }).optional(),
		made: z.strictObject({ at: dayOrTime, machine: machine.optional() }),
		booster: boosterBlock.optional(),
	})
	.refine((note) => isClosed(note.state) === (note.closed !== undefined), { path: ['closed'], message: 'a Note that is done or dropped says when, and only such a one' })
	.refine((note) => note.state !== 'ready' || note.ready !== undefined, { path: ['ready'], message: 'a ready Note says since when' });

export type Note = z.infer<typeof noteSchema>;
export type Words = NonNullable<Note['words']>;

const topicSchema = z.strictObject({
	schema: z.literal(NOTE_SCHEMA),
	id: topicId,
	key: projectKeyField.optional(),
	name: line,
	about: longText.optional(),
	yours: topicParts.optional(),
	made: noteTime,
	booster: boosterBlock.optional(),
});

export type Topic = z.infer<typeof topicSchema>;

/** What a list calls a Note: a raw one by the Operator's newest words, as on the board. */
export const nameOfNote = ({ title, words }: Pick<Note, 'title' | 'words'>): string => title ?? oneLine(words?.[0]?.text ?? '', 80);

/** For the snapshot of the home's formats. */
export const noteFormats = { Note: noteSchema, topic: topicSchema };

/** What a check found, in one line: the fields and what is wrong with them. */
export const faultsOf = (error: z.ZodError): string => error.issues.map(({ path, message }) => (path.length ? `${path.join('.')}: ${message}` : message)).join('; ');

/** The file of a Note or a topic, checked as a read checks it. The fields stand in the order of the schema, and the block of booster in its own. */
function render<T extends Note | Topic>(schema: z.ZodType<T>, value: T): string {
	const checked = schema.safeParse(value);
	if (!checked.success) throw new KalfaError(`${value.id}: ${faultsOf(checked.error)}`);
	return `${JSON.stringify(value.booster ? { ...checked.data, booster: value.booster } : checked.data, undefined, 2)}\n`;
}

export const renderNote = (note: Note): string => render(noteSchema, note);
export const renderTopic = (topic: Topic): string => render(topicSchema, topic);

/** The object in a JSON file. The parser's own message quotes the text, so it is not told. */
export function parseObject(source: string, path: string): Record<string, unknown> {
	let data: unknown;
	try {
		data = JSON.parse(source);
	} catch {
		throw new KalfaError(`${path}: not valid JSON`);
	}
	if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new KalfaError(`${path}: no JSON object`);
	return data as Record<string, unknown>;
}

/** Checks `data` as the file at `path` whose name gives the id. */
export function checkForm<T extends { id: string }>(schema: z.ZodType<T>, data: Record<string, unknown>, path: string, id: string): T {
	const checked = schema.safeParse(data);
	if (!checked.success) throw new KalfaError(`${path}: ${faultsOf(checked.error)}`);
	if (checked.data.id !== id) throw new KalfaError(`${path}: its id is not its name`);
	return checked.data;
}

function refuseNewer({ schema }: Record<string, unknown>, path: string): void {
	if (typeof schema === 'number' && schema > NOTE_SCHEMA) throw new KalfaError(`${path}: its schema ${schema} is newer than this kalfa reads (${NOTE_SCHEMA}); upgrade kalfa`);
}

function readForm<T extends Note | Topic>(schema: z.ZodType<T>, data: Record<string, unknown>, path: string, id: string): T {
	refuseNewer(data, path);
	const value = checkForm(schema, data, path, id);
	return value.booster ? { ...value, booster: data.booster as BoosterBlock } : value;
}

export const readNote = (data: Record<string, unknown>, path: string, id: string): Note => readForm(noteSchema, data, path, id);
export const readTopic = (data: Record<string, unknown>, path: string, id: string): Topic => readForm(topicSchema, data, path, id);

/** Names the text of a file, so that a change can say which one it was made on. */
export const versionOf = (source: string): string => createHash('sha256').update(source).digest('hex').slice(0, 16);

/** A time as kalfa writes it: without the zeros at its end, as Go does, so that booster gives back the same text. */
export const timeText = (at: Date): string => at.toISOString().replace(/\.?0+Z$/, 'Z');
