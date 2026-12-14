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
 * The format this kalfa writes. Raise it with every change of a file format of
 * the home: records, Rule packs, Task Records, the Agent registry, request
 * threads, deferred items, and what the refs of a machine hold in the sync: its
 * state and the manifests of its Code bundles, with the number beside them, and
 * the code in refs of its own. test/home-format.test.ts fails on a change without
 * it; a new kind of file in the home joins that test. booster's notes are none
 * of them: kalfa never reads one, and their form is booster's to change.
 */
export const HOME_FORMAT = 6;

export const formatPath = (home: string): string => join(home, 'format.yaml');

/** The format file of this kalfa, for a home and for a machine's ref. */
export const formatText = `# The format of the files in this Memory home; kalfa raises it (ADR 0004).\nformat: ${HOME_FORMAT}\n`;

const formatSchema = z.looseObject({ format: z.int().min(1) });

/** The number in the text of a format file, of this home or of a fetched one. */
export function parseFormat(text: string, path: string): number {
	let data: unknown;
	try {
		data = parse(text);
	} catch {
		data = undefined;
	}
	const file = formatSchema.safeParse(data);
	if (!file.success) throw new KalfaError(`${path}: the format file of a Memory home holds \`format: <number>\``);
	return file.data.format;
}

/** The home's number; none in a home that no kalfa has written to since the number exists. */
export function homeFormat(home: string): number | undefined {
	const path = formatPath(home);
	return existsSync(path) ? parseFormat(readFileSync(path, 'utf8'), path) : undefined;
}

/** What a write adds to the home: the format file, when it is missing or older than this kalfa. A newer number stays. */
export function formatWrites(home: string): { path: string; text: string }[] {
	return (homeFormat(home) ?? 0) < HOME_FORMAT ? [{ path: formatPath(home), text: formatText }] : [];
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
