// What every file of a Shared home has to be before the live files become it:
// each kind is read with the parser that reads it in use, so a merge that git
// made without a conflict, but that gives a file nobody can read, stops too.
import { checkDays } from '../../src/core/active-days.ts';
import { registryFormat } from '../../src/core/agents.ts';
import { checkCheckpoint } from '../../src/core/checkpoint.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { LAYER_FOLDERS, shortestKey } from '../../src/core/memory/home.ts';
import { parseFormat } from '../../src/core/memory/home-format.ts';
import { parseMemoryRecord } from '../../src/core/memory/record.ts';
import { checkNoteFile } from '../../src/core/planner/note-files.ts';
import { parsePackRule, parseSkill } from '../../src/core/rules/pack.ts';
import { parseRecord } from '../../src/core/task-record.ts';
import { parseVersioned } from '../../src/core/versioned-file.ts';
import { parseItem } from '../planner/deferred.ts';
import { threadFormat } from '../agents/threads.ts';

/** `format` is the number of the home that the file is in. */
type Parser = (text: string, path: string, id: string, format: number | undefined) => unknown;

/** The files at the root of a home and its threads. */
const IN_HOME: readonly (readonly [RegExp, Parser])[] = [
	[/^format\.yaml$/, (text, path) => parseFormat(text, path)],
	[/^agents\.yaml$/, (text, path) => parseVersioned(text, path, registryFormat)],
	[/^requests\/([^/]+)\.yaml$/, (text, path) => parseVersioned(text, path, threadFormat)],
];

/** The files of a layer, by their path in its folder. */
const IN_LAYER: readonly (readonly [RegExp, Parser])[] = [
	[/^([^/]+)\.md$/, parseMemoryRecord],
	[/^(?:archive\/)?tasks\/([^/]+)\.md$/, parseRecord],
	[/^(?:archive\/)?checkpoints\/([^/]+)\/[^/]+\.md$/, checkCheckpoint],
	[/^active-days\/([^/]+)$/, checkDays],
	[/^deferred\/([^/]+)\.md$/, parseItem],
	[/^notes\/([^/.][^/]*)\.json$/, (text, path, _id, format) => checkNoteFile(text, path, format)],
	[/^rules\/([^/]+)\.md$/, parsePackRule],
	[/^skills\/([^/]+)\/SKILL\.md$/, parseSkill],
];

/** The folders of `projects/` that are layers among the files of a home, as the list of layers finds them: the first one of a key that holds a record or a folder of a layer. What lies in other folders of a layer is carried along unread. */
function layerOf(paths: Iterable<string>): (path: string) => string | undefined {
	const layers = new Set<string>();
	for (const path of paths) {
		const parts = path.split('/');
		if (parts[0] !== 'projects') continue;
		for (let i = 1 + shortestKey(parts[1]); i < parts.length; i++) if (i === parts.length - 1 ? path.endsWith('.md') : LAYER_FOLDERS.has(parts[i]!)) layers.add(parts.slice(0, i).join('/'));
	}
	return (path) => {
		const parts = path.split('/');
		if (parts[0] === 'personal' && parts.length > 1) return 'personal';
		for (let i = 3; i < parts.length; i++) {
			const dir = parts.slice(0, i).join('/');
			if (layers.has(dir)) return dir;
		}
		return undefined;
	};
}

/** Gives the parser of a file among `paths`, all the files of a home, with the id that its name gives; none for a file that kalfa carries without reading it. */
export function kindsIn(paths: Iterable<string>): (path: string) => { parse: Parser; id: string } | undefined {
	const layer = layerOf(paths);
	return (path) => {
		const dir = layer(path);
		const rest = dir === undefined ? path : path.slice(dir.length + 1);
		for (const [name, parse] of dir === undefined ? IN_HOME : IN_LAYER) {
			const match = name.exec(rest);
			if (match) return { parse, id: match[1] ?? '' };
		}
		return undefined;
	};
}

/** A file that cannot be used, and why. */
export interface Fault {
	path: string;
	why: string;
}

/** Why each of `files` cannot be used, for those of the home with the files `paths` and the number `format` that cannot. Whatever a parser throws is a fault of the file: the live home must not get one that a read stumbles over. */
export function faultsOf(paths: Iterable<string>, files: Iterable<{ path: string; content: Buffer }>, format: number | undefined): Fault[] {
	const kindOf = kindsIn(paths);
	const faults: Fault[] = [];
	for (const { path, content } of files) {
		const kind = kindOf(path);
		try {
			kind?.parse(content.toString('utf8'), path, kind.id, format);
		} catch (error) {
			const { message } = error as Error;
			// Most of kalfa's own messages start with the path, which the fault has already.
			faults.push({ path, why: error instanceof KalfaError ? message.replace(`${path}: `, '') : message.split('\n')[0]! });
		}
	}
	return faults;
}
