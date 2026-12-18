// The one form of what kalfa prints (ADR 0007): lists, details, tables and
// plain messages, the same for a terminal, an agent and a pipe. Only the width
// and the colour differ, and no meaning is in a colour alone. A command gives
// what it has to say; how that looks is decided here.
//
// stderr is never cut or wrapped: another program takes its first line as the
// reason of a failure.
import { stripVTControlCharacters, styleText } from 'node:util';
import { type Io, PIPE, type Screen } from './io.ts';
import { cutTo, onOneLine, padTo, widthOf, wrapTo } from './text-width.ts';

/** The most items that a list shows without `--all`. */
export const MOST = 50;

const GAP = '   ';
/** A column is as wide as its widest text that is no wider than this, so that one long id does not push every text away. */
const MOST_COLUMN = 40;
const COLUMN_SHARE = 0.35;
/** A text with less room than this says nothing, so it is left out. */
const LEAST_TEXT = 8;

export interface Item {
	/** One word for how it stands, or what kind it is. */
	state?: string;
	/** What names it in a command; never cut. */
	id: string;
	/** Short columns between the id and the text. */
	facts?: readonly string[];
	text?: string;
	/** What it asks for, such as `next`: a line of its own for each. */
	more?: readonly (readonly [name: string, text: string])[];
}

export interface Group {
	/** With one, the group shows also when it has no items. */
	title?: string;
	items: readonly Item[];
}

export interface List {
	/** What it is, where, and how many: the parts of the first line. */
	title: readonly string[];
	groups: readonly Group[];
	/** What to do with an item, under the list. */
	after?: readonly string[];
	/** What was left out, for stderr. */
	left?: readonly string[];
}

/** A fact of a detail; an absent one has no line, and one with several values a line for each. */
export type Fact = readonly [name: string, value: string | readonly string[] | undefined];

export interface Detail {
	title: string;
	facts: readonly Fact[];
	/** Shown whole, as it was written. */
	text?: string;
}

type Style = Parameters<typeof styleText>[0];

/** The words for a state that stand out, beside the word itself. */
const STATE_STYLES: Readonly<Record<string, Style>> = { open: 'green', on: 'green', active: 'green', working: 'green', 'in use': 'green', problem: 'red', blocked: 'yellow', waits: 'yellow', off: 'dim', closed: 'dim', done: 'dim', dropped: 'dim' };

const screenOfIo = (io: Io): Screen => io.screen ?? PIPE;

const paint = ({ colour }: Screen, style: Style | undefined, text: string): string => (colour && style && text ? styleText(style, text, { validateStream: false }) : text);

const print = (io: Io, lines: readonly string[]): void => io.out(lines.join('\n'));

/** How wide a column is that holds `texts`. */
function columnFor(texts: readonly string[], width: number): number {
	const most = Math.min(MOST_COLUMN, Math.floor(width * COLUMN_SHARE));
	return Math.max(0, ...texts.map(widthOf).filter((each) => each <= most));
}

interface Columns {
	state: number;
	id: number;
	facts: readonly number[];
}

function columnsOf(items: readonly Item[], width: number): Columns {
	const most = Math.max(0, ...items.map(({ facts = [] }) => facts.length));
	const names = items.flatMap(({ id, more = [] }) => [id, ...more.map(([name]) => `  ${name}`)]);
	return {
		state: Math.max(0, ...items.map(({ state = '' }) => widthOf(state))),
		id: columnFor(names, width),
		facts: Array.from({ length: most }, (_, i) => columnFor(items.map(({ facts = [] }) => facts[i] ?? ''), width)),
	};
}

/** `rest` behind a line that is `used` columns wide, cut to what is left of the screen. */
function behind(rest: string, used: number, width: number): string {
	const room = width - used - GAP.length;
	return rest.trim() && room >= LEAST_TEXT ? `${GAP}${cutTo(rest, room)}` : '';
}

function itemLines({ state = '', id, facts = [], text = '', more = [] }: Item, columns: Columns, screen: Screen): string[] {
	const before = columns.state ? `${paint(screen, STATE_STYLES[state], state)}${' '.repeat(columns.state - widthOf(state))}${GAP}` : '';
	const start = columns.state ? columns.state + GAP.length : 0;
	const line = (name: string, style: Style, lead: string, rest: string) => {
		const tail = behind(rest, start + Math.max(columns.id, widthOf(name)), screen.width);
		return `${lead}${paint(screen, style, name)}${tail && `${' '.repeat(Math.max(0, columns.id - widthOf(name)))}${tail}`}`.trimEnd();
	};
	const cells = [...columns.facts.map((width, i) => [facts[i] ?? '', width] as const).filter(([, width]) => width).map(([fact, width]) => padTo(onOneLine(fact), width)), onOneLine(text)];
	return [line(id, 'cyan', before, cells.join(GAP).trimEnd()), ...more.map(([name, value]) => line(columns.state ? name : `  ${name}`, 'dim', ' '.repeat(start), onOneLine(value)))];
}

/** A list: what it is and how many, then a line for each item. */
export function printList(io: Io, { title, groups, after = [], left = [] }: List): void {
	const screen = screenOfIo(io);
	const full = groups.filter(({ title: name, items }) => name || items.length);
	const columns = columnsOf(full.flatMap(({ items }) => items), screen.width);
	const blocks = full.map(({ title: name, items }) => [...(name ? [titleOf(io, name)] : []), ...items.flatMap((item) => itemLines(item, columns, screen))]);
	const head = titleOf(io, title.filter(Boolean).join(' · '));
	const ends = after.length ? [after.flatMap((line) => wrapTo(line, screen.width))] : [];
	print(io, [[head], ...blocks, ...ends].flatMap((block, i) => (i ? ['', ...block] : block)));
	for (const line of left) io.err(line);
}

/** The items to show of `all`: the first ones, or with `every` each of them; and the line on what was left out. */
export function firstOf<T>(all: readonly T[], every: boolean | undefined, what: string): { shown: readonly T[]; left: string[] } {
	const over = all.length - MOST;
	return every || over <= 0 ? { shown: all, left: [] } : { shown: all.slice(0, MOST), left: [`${over} more ${what} left out: --all`] };
}

/** Lines of `name  value`, with a value that is too long wrapped in its own column. `column`: how wide the names are, where the facts come one by one. */
export function printFacts(io: Io, facts: readonly Fact[], column?: number): void {
	const screen = screenOfIo(io);
	const given = facts.flatMap(([name, value]) => (value === undefined ? [] : [[name, typeof value === 'string' ? [value] : value] as const]));
	const width = column ?? Math.max(0, ...given.map(([name]) => widthOf(name)));
	const start = width + GAP.length;
	const lines = given.flatMap(([name, values]) =>
		values
			.flatMap((value) => wrapTo(value, Math.max(LEAST_TEXT, screen.width - start)))
			.map((line, i) => (i ? `${' '.repeat(start)}${line}` : `${paint(screen, 'dim', name)}${' '.repeat(Math.max(0, start - widthOf(name)))}${line}`).trimEnd()),
	);
	if (lines.length) print(io, lines);
}

/** One thing: its facts, then its text as it was written. */
export function printDetail(io: Io, { title, facts, text }: Detail): void {
	const screen = screenOfIo(io);
	print(io, [...wrapTo(onOneLine(title), screen.width).map((line) => paint(screen, 'bold', line)), '']);
	printFacts(io, facts);
	if (text) printText(io, `\n${text}`);
}

/** A text as it was written: never cut or wrapped, so it can be copied. */
export const printText = (io: Io, text: string): void => print(io, [stripVTControlCharacters(text)]);

const titleOf = (io: Io, title: string): string => paint(screenOfIo(io), 'bold', cutTo(onOneLine(title), screenOfIo(io).width));

export const printTitle = (io: Io, title: string): void => print(io, [titleOf(io, title)]);

/** The title of a part, with an empty line before it. */
export const printHeading = (io: Io, title: string): void => print(io, ['', titleOf(io, title)]);

/** The items of a list alone, under a title of their own; their columns are as wide as those of all the `beside` ones. */
export function printItems(io: Io, items: readonly Item[], beside = items): void {
	const screen = screenOfIo(io);
	const columns = columnsOf(beside, screen.width);
	if (items.length) print(io, items.flatMap((item) => itemLines(item, columns, screen)));
}

/** What a command did, or prose: whole, wrapped at the width. */
export const say = (io: Io, ...lines: readonly string[]): void => print(io, lines.flatMap((line) => wrapTo(line, screenOfIo(io).width)));

/** The rows of a table in aligned columns, each cut to the width; `right` names the columns that hold numbers. */
export function printTable(io: Io, rows: readonly (readonly string[])[], right: readonly number[] = []): void {
	const { width } = screenOfIo(io);
	const clean = rows.map((row) => row.map(onOneLine));
	const widths = Array.from({ length: Math.max(0, ...clean.map((row) => row.length)) }, (_, i) => Math.max(0, ...clean.map((row) => widthOf(row[i] ?? ''))));
	const cell = (text: string, i: number) => (right.includes(i) ? `${' '.repeat(widths[i]! - widthOf(text))}${text}` : padTo(text, widths[i]!));
	if (clean.length) print(io, clean.map((row) => cutTo(`  ${row.map(cell).join(GAP)}`.trimEnd(), width)));
}

/** `1 machine`, `2 machines`. */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
