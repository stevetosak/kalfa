// What a Note or a topic says and its old form has no field for (ADR 0006): with
// `migrate --back` it goes into the old file, and the next move reads it from
// there. In a card and a topic it stands under a key that booster keeps without
// knowing it, in a deferred item in a comment at the end of the body.
//
// Each field stands there with what the old form alone says of it. booster and
// `kalfa defer` go on changing the file and know nothing of this, so a field
// counts only while the rest of the file still says the same: what they wrote
// since is never undone.
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { KalfaError } from '../errors.ts';
import type { Note, Topic } from './note.ts';

export const EXTRAS_KEY = 'kalfa';

const extrasSchema = z.strictObject({
	/** The state that the old form gave, for what holds in one state alone. */
	state: z.string().optional(),
	/** By field, those of booster's block as `booster.<field>`. An absent `old` or `is` is an absent field. */
	fields: z.record(z.string(), z.strictObject({ old: z.unknown().optional(), is: z.unknown().optional() })),
});
export type Extras = z.infer<typeof extrasSchema>;

type Fields = Record<string, unknown>;
const BOARD = 'booster.';
/** What holds only in the state in which it was written. */
const OF_STATE: ReadonlySet<string> = new Set(['condition', 'ready']);

const said = (fields: Fields): Fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

function flat({ booster, ...rest }: Note | Topic): Fields {
	return said({ ...rest, ...Object.fromEntries(Object.entries(booster ?? {}).map(([name, value]) => [`${BOARD}${name}`, value])) });
}

function nested<T extends Note | Topic>(fields: Fields): T {
	const entries = Object.entries(said(fields));
	const board = entries.flatMap(([name, value]) => (name.startsWith(BOARD) ? [[name.slice(BOARD.length), value] as const] : []));
	const rest = Object.fromEntries(entries.filter(([name]) => !name.startsWith(BOARD)));
	// A block that booster filled again since has the form that a card gives it.
	return { ...rest, ...(board.length && { booster: { schema: 1, ...Object.fromEntries(board) } }) } as unknown as T;
}

/** What `value` says beside its old form, which alone reads as `base`; none when that says it all. */
export function extrasOf<T extends Note | Topic>(base: T, value: T): Extras | undefined {
	const [old, is] = [flat(base), flat(value)];
	const names = [...new Set([...Object.keys(old), ...Object.keys(is)])].filter((name) => !isDeepStrictEqual(old[name], is[name]));
	if (!names.length) return undefined;
	return { ...('state' in base && { state: base.state }), fields: Object.fromEntries(names.map((name) => [name, said({ old: old[name], is: is[name] })])) };
}

/** What an old file says together with its extras. */
export function withExtras<T extends Note | Topic>(base: T, extras: Extras | undefined): T {
	if (!extras) return base;
	const fields = flat(base);
	const isInState = !('state' in base) || base.state === extras.state;
	for (const [name, { old, is }] of Object.entries(extras.fields)) if (isDeepStrictEqual(fields[name], old) && (isInState || !OF_STATE.has(name))) fields[name] = is;
	return nested<T>(fields);
}

export function readExtras(data: unknown, path: string): Extras | undefined {
	if (data === undefined) return undefined;
	const extras = extrasSchema.safeParse(data);
	if (!extras.success) throw new KalfaError(`${path}: what kalfa kept in it beside the old form cannot be read`);
	return extras.data;
}

const COMMENT = /(?:^|\n\n)<!-- kalfa: (\{.*\}) -->$/;

/** The body of a deferred item with its extras at the end. No `>` stands in them, so nothing ends the comment early. */
export function joinExtras(body: string, extras: Extras | undefined): string {
	if (!extras) return body;
	const json = JSON.stringify(extras).replace(/[<>]/g, (sign) => (sign === '<' ? '\\u003c' : '\\u003e'));
	return `${body}${body && '\n\n'}<!-- kalfa: ${json} -->`;
}

/** Takes the extras off a body. A comment that is not kalfa's stays in it. */
export function splitExtras(body: string): { body: string; extras?: unknown } {
	const match = COMMENT.exec(body);
	if (!match) return { body };
	try {
		return { body: body.slice(0, match.index), extras: JSON.parse(match[1]!) };
	} catch {
		return { body };
	}
}
