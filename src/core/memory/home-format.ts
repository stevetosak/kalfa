// The format number of a Memory home (ADR 0004): one number for the formats of
// all its files, in a file of its own at the home's root. A file's own
// `schema` was never raised when a field was added, and a strict header makes
// an older kalfa refuse a field it does not know; this number tells that kalfa
// beforehand that the home holds files it may not read.
// The file's own format never changes but by new keys, so every kalfa can read
// the number of every home.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { KalfaError } from '../errors.ts';

/**
 * The newest format this kalfa knows: it reads and writes a home with this
 * number or an older one. Raise it with every change of a file format of the
 * home: records, Rule packs, Task Records, the Agent registry, request threads,
 * Notes and their topics. test/home-format.test.ts fails on a change without it;
 * a new kind of file in the home joins that test.
 *
 * The number that a home has is another thing (ADR 0006): home-raise.ts says
 * which one a write gives it.
 */
export const HOME_FORMAT = 8;

/** The first number of a home in which a Note or a Task Record can name its kind of work. */
export const KINDS_FORMAT = 8;

/** The first number of a home in which Notes are written: one with a lower number has not moved to them. */
export const NOTES_FORMAT = 7;

/** The last number of a home whose cards and deferred items are in their old form. */
export const BEFORE_NOTES = 6;

/**
 * The format of what the refs of a machine hold in the sync: its state and the
 * manifests of its Code bundles, with the number beside them, and the code in
 * refs of its own. It counts with the home's numbers, because an older kalfa
 * compares it with the one it knows. Raise it to HOME_FORMAT with a change of
 * one of these files, and only then: the machines with an older kalfa cannot
 * read the state of this one afterwards.
 */
const REF_FORMAT = 6;

export const formatPath = (home: string): string => join(home, 'format.yaml');

const formatText = (format: number): string => `# The format of the files in this Memory home; kalfa raises it (ADR 0004).\nformat: ${format}\n`;

/** The file that gives a home the number `to`, also an older one: only the way back of the Notes lowers it (ADR 0006). */
export const formatFile = (home: string, to: number): { path: string; text: string } => ({ path: formatPath(home), text: formatText(to) });

/** The format file in a machine's ref. `knows` says which home this machine's kalfa can read; an older kalfa passes over the key. */
export const refFormatText = `# The format of what this machine says of itself, and the newest format of a Memory home that its kalfa knows (ADR 0006).\nformat: ${REF_FORMAT}\nknows: ${HOME_FORMAT}\n`;

const formatSchema = z.looseObject({ format: z.int().min(1), knows: z.int().min(1).optional() });

function parseFormatFile(text: string, path: string): z.infer<typeof formatSchema> {
	let data: unknown;
	try {
		data = parse(text);
	} catch {
		data = undefined;
	}
	const file = formatSchema.safeParse(data);
	if (!file.success) throw new KalfaError(`${path}: the format file of a Memory home holds \`format: <number>\``);
	return file.data;
}

/** The number in the text of a format file, of this home or of a fetched one. */
export const parseFormat = (text: string, path: string): number => parseFormatFile(text, path).format;

/** The newest format that the kalfa of a machine knows, by the format file of its ref; none from a kalfa that did not say it yet. */
export const parseKnown = (text: string, path: string): number | undefined => parseFormatFile(text, path).knows;

/** The home's number; none in a home that no kalfa has written to since the number exists. */
export function homeFormat(home: string): number | undefined {
	const path = formatPath(home);
	return existsSync(path) ? parseFormat(readFileSync(path, 'utf8'), path) : undefined;
}

/** What a write that gives the home the number `to` adds to it: the format file, when it is missing or has an older one. A newer number stays. */
export function formatWrites(home: string, to: number): { path: string; text: string }[] {
	return (homeFormat(home) ?? 0) < to ? [{ path: formatPath(home), text: formatText(to) }] : [];
}

/**
 * What to say of a home with this number when it is newer than this kalfa;
 * none when it is not. Reads and writes go on in such a home. A sync asks this
 * of a fetched commit before it moves the live files to it.
 */
export function newerFormat(format: number | undefined): string | undefined {
	if (format === undefined || format <= HOME_FORMAT) return undefined;
	return `its format ${format} is newer than this kalfa knows (${HOME_FORMAT}): upgrade kalfa; until then a file in a newer format is left out`;
}
