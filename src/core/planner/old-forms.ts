// The files from before the Note (ADR 0006), read as Notes: booster's cards and
// topics, and the deferred items. In a home that was not moved yet booster
// writes the first two and `kalfa defer` the third; what `kalfa planner note
// migrate --back` writes is made in old-forms-back.ts. Part 8 of the Plan takes
// both files away.
//
// Nothing that a card says is lost here: what only the board needs goes into the
// block `booster` under the names of the ADR, and a field that kalfa does not
// know goes there under `unknown`.
import { parse } from 'yaml';
import { z } from 'zod';
import { KalfaError } from '../errors.ts';
import { recordId } from '../memory/record.ts';
import { EXTRAS_KEY, readExtras, splitExtras, withExtras } from './old-extras.ts';
import { type BoosterBlock, checkForm, faultsOf, isClosed, NOTE_PARTS, noteTime, type Note, type NotePart, type NoteState, projectKeyField, TOPIC_PARTS, type Topic, topicId } from './note.ts';

const some = z.string().min(1);
/** The schema of the block `booster` that this makes. */
export const BLOCK = 1;

const cardSchema = z.looseObject({
	schema: z.literal(1),
	id: topicId,
	key: projectKeyField.optional(),
	project: some.optional(),
	machine: some.optional(),
	column: z.enum(['inbox', 'ready', 'done']),
	rank: z.number().optional(),
	approved: noteTime.optional(),
	readyOn: some.optional(),
	notes: z.array(z.looseObject({ text: some, written: noteTime, context: z.string().optional() })).min(1),
	title: some.optional(),
	goal: some.optional(),
	doneWhen: some.optional(),
	topic: some.optional(),
	later: z.boolean().optional(),
	mark: z.unknown().optional(),
	yours: z.array(z.enum([...NOTE_PARTS, 'mark'])).optional(),
	task: z.looseObject({ id: some, key: projectKeyField.optional(), project: some.optional() }).optional(),
	sentBack: z.unknown().optional(),
	pullRequest: z.string().optional(),
	closed: z.looseObject({ how: some, at: noteTime, result: some.optional() }).optional(),
	joined: z.unknown().optional(),
	local: z.boolean().optional(),
});

/** The block with the fields that say something; none when there is no such field. */
function blockOf(fields: Record<string, unknown>): BoosterBlock | undefined {
	const said = Object.entries(fields).filter(([, value]) => value !== undefined);
	return said.length ? { schema: BLOCK, ...Object.fromEntries(said) } : undefined;
}

const filled = <T extends object>(fields: T): T | undefined => (Object.keys(fields).length ? fields : undefined);

/** Without the keys that hold nothing, as a file has it. */
const said = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;

/** A card closed as a duplicate has its work in another one, so it was dropped. */
const stateOf = ({ column, later, closed }: z.infer<typeof cardSchema>): NoteState => (column === 'done' ? (closed?.how === 'duplicate' ? 'dropped' : 'done') : column === 'inbox' && later ? 'deferred' : column);

export function readCard(data: Record<string, unknown>, path: string, id: string): Note {
	const card = checkForm(cardSchema, data, path, id);
	const { schema: _, id: _id, key, project, machine, column: _column, rank, approved, readyOn, notes, title, goal, doneWhen, topic, later, mark, yours = [], task, sentBack, pullRequest, closed, joined, local, [EXTRAS_KEY]: extras, ...unknown } = card;
	const state = stateOf(card);
	if (isClosed(state) !== (closed !== undefined)) throw new KalfaError(`${path}: closed: a card of Done says when it was closed, and only such a one`);
	if (state === 'ready' && !approved) throw new KalfaError(`${path}: approved: a card of Ready says since when`);
	const { at, result, ...board } = closed ?? { at: '' };
	const contexts = Object.fromEntries(notes.flatMap(({ written, context }) => (context ? [[written, context]] : [])));
	const parts = yours.filter((part): part is NotePart => part !== 'mark');
	// What a file should not have where it stands, and the new form has no place for.
	const odd = { ...(later && state !== 'deferred' ? { later } : {}), ...(readyOn && !approved ? { readyOn } : {}) };
	const note = said<Note>({
		schema: 2,
		id,
		key,
		state,
		title,
		words: notes.map(({ text, written }) => ({ text, written })),
		goal,
		doneWhen,
		topic,
		yours: parts.length ? parts : undefined,
		task: task && said({ id: task.id, key: task.key }),
		ready: approved ? said({ at: approved, machine: readyOn }) : undefined,
		closed: closed && said({ at, result }),
		made: said({ at: notes.at(-1)!.written, machine }),
		booster: blockOf({ project, taskProject: task?.project, contexts: filled(contexts), rank, local, pullRequest, mark, markRefused: yours.includes('mark') || undefined, sentBack, closed: filled(board), joined, unknown: filled({ ...unknown, ...odd }) }),
	});
	return withExtras(note, readExtras(extras, path));
}

const topicSchema = z.looseObject({
	schema: z.literal(1),
	id: topicId,
	key: projectKeyField.optional(),
	project: some.optional(),
	made: noteTime,
	name: some,
	about: some.optional(),
	yours: z.array(z.enum(TOPIC_PARTS)).optional(),
	local: z.boolean().optional(),
});

export function readOldTopic(data: Record<string, unknown>, path: string, id: string): Topic {
	const { schema: _, id: _id, key, project, made, name, about, yours, local, [EXTRAS_KEY]: extras, ...unknown } = checkForm(topicSchema, data, path, id);
	const topic = said<Topic>({ schema: 2, id, key, name, about, yours: yours?.length ? yours : undefined, made, booster: blockOf({ project, local, unknown: filled(unknown) }) });
	return withExtras(topic, readExtras(extras, path));
}

/** The header of a deferred item, as `kalfa defer` writes it (modules/planner/deferred.ts). */
const itemSchema = z.strictObject({
	schema: z.literal(1),
	status: z.enum(['open', 'taken', 'dropped']),
	summary: z.string().trim().min(1),
	created: z.iso.date(),
	condition: z.string().trim().min(1).optional(),
	closed: z.iso.date().optional(),
});

const ITEM_STATES = { open: 'deferred', taken: 'done', dropped: 'dropped' } as const;

/** What a taken item became stands only in the message of the commit that took it; the move reads it there. */
export function readItem(source: string, path: string, id: string): Note {
	const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(source.replace(/\r\n/g, '\n'));
	let data: unknown;
	try {
		data = match && parse(match[1]!);
	} catch {
		// The parser's own message quotes the text.
	}
	const header = itemSchema.safeParse(data);
	if (!match || !header.success) throw new KalfaError(`${path}: not a deferred item: ${header.success ? 'it has no header' : faultsOf(header.error)}`);
	if (!recordId.safeParse(id).success) throw new KalfaError(`${path}: its name is no id`);
	const { status, summary, created, condition, closed } = header.data;
	const state = ITEM_STATES[status];
	const { body, extras } = splitExtras(match[2]!.trim());
	const note = said<Note>({
		schema: 2,
		id,
		state,
		title: summary,
		body: body || undefined,
		condition,
		closed: isClosed(state) ? { at: closed ?? created } : undefined,
		made: { at: created },
	});
	return withExtras(note, readExtras(extras, path));
}
