// What every file of a Shared home has to be before the live files become it:
// each kind is read with the parser that reads it in use, so a merge that git
// made without a conflict, but that gives a file nobody can read, stops too.
import { registryFormat } from '../../src/core/agents.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { LAYER_FOLDERS } from '../../src/core/memory/home.ts';
import { parseFormat } from '../../src/core/memory/home-format.ts';
import { parseMemoryRecord } from '../../src/core/memory/record.ts';
import { parseRule } from '../../src/core/module-source.ts';
import { parseSkill } from '../../src/core/rules/pack.ts';
import { parseRecord } from '../../src/core/task-record.ts';
import { parseVersioned } from '../../src/core/versioned-file.ts';
import { parseItem } from '../plans/deferred.ts';
import { threadFormat } from '../requests/threads.ts';

type Parser = (text: string, path: string, id: string) => unknown;

/** The files at the root of a home and its threads. */
const IN_HOME: readonly (readonly [RegExp, Parser])[] = [
	[/^format\.yaml$/, parseFormat],
	[/^agents\.yaml$/, (text, path) => parseVersioned(text, path, registryFormat)],
	[/^requests\/([^/]+)\.yaml$/, (text, path) => parseVersioned(text, path, threadFormat)],
];

/** The files of a layer, by their path in its folder. */
const IN_LAYER: readonly (readonly [RegExp, Parser])[] = [
	[/^([^/]+)\.md$/, parseMemoryRecord],
	[/^tasks\/([^/]+)\.md$/, parseRecord],
	[/^deferred\/([^/]+)\.md$/, parseItem],
	[/^rules\/([^/]+)\.md$/, (text, path, id) => parseRule(text, id, path)],
	[/^skills\/([^/]+)\/SKILL\.md$/, parseSkill],
];

/** The path in its layer's folder of a file in a layer: what follows the project key, which has two parts or more and ends where one of the folders of a layer starts. */
function pathInLayer(path: string): string | undefined {
	const [top, ...rest] = path.split('/');
	if (top === 'personal') return rest.join('/');
	if (top !== 'projects' || rest.length < 3) return undefined;
	const folder = rest.findIndex((part, i) => i >= 2 && i < rest.length - 1 && LAYER_FOLDERS.has(part));
	return rest.slice(folder < 0 ? -1 : folder).join('/');
}

/** The parser for the file at `path` of a home, with the id that its name gives; none for a file that kalfa carries without reading it. */
export function kindOf(path: string): { parse: Parser; id: string } | undefined {
	const inLayer = pathInLayer(path);
	for (const [name, parse] of inLayer === undefined ? IN_HOME : IN_LAYER) {
		const match = name.exec(inLayer ?? path);
		if (match) return { parse, id: match[1] ?? '' };
	}
	return undefined;
}

/** Why the file at `path` cannot be used with this content; none when it can. Whatever a parser throws is a fault of the file: the live home must not get one that a read stumbles over. */
export function faultOf(path: string, content: Buffer): string | undefined {
	const kind = kindOf(path);
	if (!kind) return undefined;
	try {
		kind.parse(content.toString('utf8'), path, kind.id);
		return undefined;
	} catch (error) {
		const { message } = error as Error;
		return error instanceof KalfaError ? message : `${path}: ${message.split('\n')[0]}`;
	}
}
