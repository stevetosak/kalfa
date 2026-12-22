// What a change makes of one Note or one topic (ADR 0006), and who may make it.
// An agent adds a Note, shapes it and ties it to a Task. The Operator's words,
// what they gave it themselves, and their yes are theirs: a change of those needs
// the Operator's rights. Nothing here reads or writes a file (note-store.ts).
import { z } from 'zod';
import { KalfaError } from '../errors.ts';
import { workKind } from '../work-kind.ts';
import { boosterBlock, faultsOf, isClosed, line, longText, NOTE_STATES, type Note, noteId, type NotePart, noteParts, type NoteState, noteTime, projectKeyField, taskField, timeText, type Topic, TOPIC_PREFIX, topicId, topicParts, type Words } from './note.ts';
import { NOTE_LAYERS } from './note-places.ts';

const wordsField = z.array(z.strictObject({ text: longText, written: noteTime.optional() })).min(1);

/** The project of a Note moves it to that project; `layer` names one of the two places that are of none. */
const placeFields = { key: projectKeyField.nullable().optional(), layer: z.enum(NOTE_LAYERS).optional() };

const noteFields = {
	...placeFields,
	state: z.enum(NOTE_STATES).optional(),
	title: line.nullable().optional(),
	words: wordsField.nullable().optional(),
	body: longText.nullable().optional(),
	goal: longText.nullable().optional(),
	doneWhen: longText.nullable().optional(),
	kind: workKind.nullable().optional(),
	topic: topicId.nullable().optional(),
	condition: line.nullable().optional(),
	yours: noteParts.nullable().optional(),
	task: taskField.nullable().optional(),
	/** What came of a Note that is done, or why it was dropped. */
	result: longText.nullable().optional(),
	booster: boosterBlock.nullable().optional(),
};

const noteSet = z.strictObject(noteFields);
/** What a change sets: only what it names, and null takes a field away. */
export type NoteSet = z.infer<typeof noteSet>;

const topicSet = z.strictObject({ ...placeFields, name: line.optional(), about: longText.nullable().optional(), yours: topicParts.nullable().optional(), booster: boosterBlock.nullable().optional() });
export type TopicSet = z.infer<typeof topicSet>;

const version = z.string().min(1);
/** A word and no boolean: a program that leaves out an empty value would leave out `false`, and with it the guard. */
const homeName = z.enum(['shared', 'local']);
export type HomeName = z.infer<typeof homeName>;

/** The home that the caller expects the text to land in; without it nothing is compared. */
const expectation = { expectedHome: homeName.optional() };
interface Expectation {
	expectedHome?: HomeName;
}

const changeSchemas = {
	add: z.strictObject({ add: z.strictObject({ ...noteFields, id: noteId }), ...expectation }),
	change: z.strictObject({ change: z.string().min(1), base: version.optional(), ...expectation, set: noteSet }),
	/** A topic by `topic-<id>`, since a Note can have the same id. */
	remove: z.strictObject({ remove: z.string().min(1), base: version }),
	/** Without a base it makes the topic. */
	topic: z.strictObject({ topic: topicId, base: version.optional(), ...expectation, set: topicSet }),
};

export type NoteChange =
	| ({ add: NoteSet & { id: string } } & Expectation)
	/** Without a base it is made on the Note as it is now. */
	| ({ change: string; base?: string; set: NoteSet } & Expectation)
	| { remove: string; base: string }
	| ({ topic: string; base?: string; set: TopicSet } & Expectation);

/** Checks one change, which `where` names in a message. A block `booster` comes back as it was given. */
export function checkChange(change: Record<string, unknown>, where = ''): NoteChange {
	const [kind, ...others] = (Object.keys(changeSchemas) as (keyof typeof changeSchemas)[]).filter((one) => one in change);
	if (!kind || others.length) throw new KalfaError(`${where}a change is one of ${Object.keys(changeSchemas).join(', ')}`);
	const checked = (changeSchemas[kind] as z.ZodType<NoteChange>).safeParse(change);
	if (!checked.success) throw new KalfaError(`${where}${faultsOf(checked.error)}`);
	return withRawBooster(checked.data, change);
}

/** Checks the changes of a document. Whoever writes one has read the Notes before, so a change there says which version it was made on. */
export function parseChanges(data: unknown, schemaNumber: number): NoteChange[] {
	const document = z.strictObject({ schema: z.literal(schemaNumber), changes: z.array(z.record(z.string(), z.unknown())).min(1) }).safeParse(data);
	if (!document.success) throw new KalfaError(`the document of changes: ${faultsOf(document.error)}`);
	return document.data.changes.map((raw, n) => {
		const change = checkChange(raw, `changes.${n}: `);
		if ('change' in change && change.base === undefined) throw new KalfaError(`changes.${n}: a change names the version that it was made on (base)`);
		return change;
	});
}

/** A check gives an object with its known keys first; the block stays in the order that booster wrote. */
function withRawBooster(checked: NoteChange, raw: Record<string, unknown>): NoteChange {
	const blockIn = (fields: unknown) => (fields as { booster?: NoteSet['booster'] }).booster;
	if ('add' in checked) return checked.add.booster ? { ...checked, add: { ...checked.add, booster: blockIn(raw.add) } } : checked;
	if ('remove' in checked || !checked.set.booster) return checked;
	return { ...checked, set: { ...checked.set, booster: blockIn(raw.set) } } as NoteChange;
}

/** Who makes a change, when and where. */
export interface Writer {
	/** Whether it has the rights of the Operator. */
	operator: boolean;
	now: Date;
	machine?: string;
}

function onlyOperator({ operator }: Writer, id: string, what: string): void {
	if (!operator) throw new KalfaError(`${id}: ${what} is the Operator's alone: it needs --operator, which only they give`);
}

/** The new value of a field: what the change sets, none for null, else the one it has. */
const setTo = <T>(set: T | null | undefined, has: T | undefined): T | undefined => (set === undefined ? has : (set ?? undefined));

const without = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;

const textsOf = (words: readonly { text: string }[] | undefined): string => JSON.stringify((words ?? []).map(({ text }) => text));

/** The words with a time each. Those without one are new: each gets a time of its own, the first one the newest, since booster tells words apart by it. */
function timed(words: NonNullable<NoteSet['words']>, now: Date): Words {
	const fresh = words.filter(({ written }) => written === undefined).length;
	const taken = new Set(words.flatMap(({ written }) => written ?? []));
	let at = now.getTime() + fresh;
	return words.map(({ text, written }) => {
		if (written !== undefined) return { text, written };
		let time: string;
		do time = timeText(new Date(--at));
		while (taken.has(time));
		taken.add(time);
		return { text, written: time };
	});
}

const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Whether a set of ready gives the yes anew: the one that it has names another machine, and only the one it names starts the work. One that names none can be of this machine, where a new time would start the work twice. */
const isTakenOver = ({ state, ready }: Note, set: NoteSet, { machine }: Writer): boolean => set.state === 'ready' && state === 'ready' && ready?.machine !== undefined && ready.machine !== machine;

/** The state with what belongs to it: the yes and its time, the close and its result, the condition. */
function stateFields(was: Note, set: NoteSet, writer: Writer): Pick<Note, 'state' | 'ready' | 'closed' | 'condition'> {
	const { now, machine } = writer;
	const state = set.state ?? was.state;
	const isMoved = state !== was.state;
	const at = timeText(now);
	if (set.condition && state !== 'deferred') throw new KalfaError(`${was.id}: only a deferred Note has a condition`);
	if (set.result && !isClosed(state)) throw new KalfaError(`${was.id}: only a Note that is done or dropped has a result`);
	const keepsCondition = state === 'deferred' || isClosed(state);
	const closed = isClosed(state) ? without({ at: isMoved || !was.closed ? at : was.closed.at, result: setTo(set.result, isMoved ? undefined : was.closed?.result) }) : undefined;
	return {
		state,
		ready: state === 'ready' ? (isMoved || !was.ready || isTakenOver(was, set, writer) ? without({ at, machine }) : was.ready) : isClosed(state) ? was.ready : undefined,
		closed,
		condition: keepsCondition ? setTo(set.condition, was.condition) : undefined,
	};
}

/** The parts that the Operator gave, after a change of these: what they write is theirs until they empty it. */
function given<T extends string>(yours: readonly T[] | undefined, changed: ReadonlyMap<T, boolean>): T[] | undefined {
	const kept = (yours ?? []).filter((part) => changed.get(part) !== false);
	const added = [...changed].flatMap(([part, isTheirs]) => (isTheirs && !kept.includes(part) ? [part] : []));
	const all = [...kept, ...added];
	return all.length ? all : undefined;
}

const isOpen = (state: NoteState): boolean => !isClosed(state);

/** The parts that differ between two Notes, and whether the new one says something there. A close is no change of the place, and neither is a yes. */
function changedParts(was: Note, next: Note, writer: Writer): Map<NotePart, boolean> {
	const parts = new Map<NotePart, boolean>();
	for (const part of ['title', 'goal', 'doneWhen', 'kind'] as const) if (was[part] !== next[part]) parts.set(part, next[part] !== undefined);
	const isDeferral = isOpen(was.state) && isOpen(next.state) && (was.state === 'deferred') !== (next.state === 'deferred') && !(writer.operator && next.state === 'ready');
	if (was.topic !== next.topic || isDeferral || (next.state === 'deferred' && was.condition !== next.condition)) parts.set('place', true);
	return parts;
}

/** A Note with nothing in it, for an add. */
const blank = (id: string, { now, machine }: Writer): Note => ({ schema: 2, id, state: 'inbox', made: without({ at: timeText(now), machine }) });

/** The Note after a change; refused when the writer has no right to it, or when it fits no state. */
export function changedNote(was: Note, set: NoteSet, writer: Writer): Note {
	const { id } = was;
	if (set.state === 'ready' && (was.state !== 'ready' || isTakenOver(was, set, writer))) onlyOperator(writer, id, 'ready');
	const words = set.words === undefined ? was.words : set.words ? timed(set.words, writer.now) : undefined;
	if (!isSame(words, was.words)) onlyOperator(writer, id, 'a change of its words');
	if (set.yours !== undefined && !isSame(set.yours ?? undefined, was.yours)) onlyOperator(writer, id, 'what is listed in yours');
	const next: Note = {
		...was,
		title: setTo(set.title, was.title),
		words,
		body: setTo(set.body, was.body),
		goal: setTo(set.goal, was.goal),
		doneWhen: setTo(set.doneWhen, was.doneWhen),
		kind: setTo(set.kind, was.kind),
		topic: setTo(set.topic, was.topic),
		task: setTo(set.task, was.task),
		booster: setTo(set.booster, was.booster),
		...stateFields(was, set, writer),
	};
	if (!next.words && !next.title) throw new KalfaError(`${id}: a Note has a title or words`);
	const parts = changedParts(was, next, writer);
	const theirs = [...parts.keys()].filter((part) => was.yours?.includes(part));
	if (theirs.length) onlyOperator(writer, id, `a change of ${theirs.join(', ')}, which they gave it,`);
	return without({ ...next, yours: set.yours !== undefined ? (set.yours ?? undefined) : writer.operator ? given(was.yours, parts) : was.yours });
}

export const newNote = ({ id, ...set }: NoteSet & { id: string }, writer: Writer): Note => changedNote(blank(id, writer), set, writer);

/** Whether an add only repeats the one that made this Note: the same words, or for a Note without any the same title and body. */
export const isRepeated = (note: Note, add: NoteSet): boolean =>
	textsOf(note.words) === textsOf(add.words ?? undefined) && (!!note.words || (note.title === (add.title ?? undefined) && note.body === (add.body ?? undefined)));

/** The topic after a change; one that is new needs a name. */
export function changedTopic(was: Topic | undefined, id: string, set: TopicSet, writer: Writer): Topic {
	const name = set.name ?? was?.name;
	if (name === undefined) throw new KalfaError(`${TOPIC_PREFIX}${id}: a new topic has a name`);
	const base = was ?? { schema: 2 as const, id, name, made: timeText(writer.now) };
	const next: Topic = { ...base, name, about: setTo(set.about, was?.about), booster: setTo(set.booster, was?.booster) };
	if (set.yours !== undefined && !isSame(set.yours ?? undefined, was?.yours)) onlyOperator(writer, `${TOPIC_PREFIX}${id}`, 'what is listed in yours');
	const parts = new Map((['name', 'about'] as const).filter((part) => was?.[part] !== next[part]).map((part) => [part, next[part] !== undefined]));
	const theirs = [...parts.keys()].filter((part) => was?.yours?.includes(part));
	if (theirs.length) onlyOperator(writer, `${TOPIC_PREFIX}${id}`, `a change of ${theirs.join(', ')}, which they gave it,`);
	return without({ ...next, yours: set.yours !== undefined ? (set.yours ?? undefined) : writer.operator ? given(was?.yours, parts) : was?.yours });
}
