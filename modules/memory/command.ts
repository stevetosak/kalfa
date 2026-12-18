// `kalfa memory`: the memory Module owns Long-term memory (ADR 0003), so it
// owns the whole command: the record subcommands (records.ts), the way of one
// record into the Shared home (promote.ts), search, lint and the Migration of
// the Task Records (migrate.ts). The Core keeps the Memory home, the record
// format and the use counts, which its own commands and the session start read
// too.
import { commandGroup, type ModuleCommands, parseCommandArgs, UsageError } from '../../src/cli/command.ts';
import type { Io } from '../../src/cli/io.ts';
import { type Item, printList, say } from '../../src/cli/output.ts';
import { requireProject } from '../../src/cli/project.ts';
import { sessionLayers } from '../../src/core/memory/session-layers.ts';
import { markUsed } from '../../src/core/memory/usage.ts';
import { loadProject, type Project } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { findingLine } from './lint.ts';
import { migrate, migrationLines, migrationPlan } from './migrate.ts';
import { lintHere, settingsOf, sourceScope } from './handlers.ts';
import { promoteCommand } from './promote.ts';
import { recordCommands } from './records.ts';
import { type Hit, openIndex } from './search.ts';

const DEFAULT_LIMIT = 10;

/**
 * Marks the Memory records among the hits as used, per layer (ADR 0002,
 * amendment 2026-11-08). Only this command does it: the session recall shows
 * hits nobody asked for, so they are not a use.
 */
function markHitsUsed(hits: readonly Hit[], project: Project | undefined, env: NodeJS.ProcessEnv): void {
	for (const layer of sessionLayers(env, project)) {
		const ids = hits.flatMap((hit) => (hit.record?.layer === layer.label ? [hit.record.id] : []));
		markUsed(layer, ids, env);
	}
}

/** The id in the command that shows a Note or a deferred item. */
const SHOWN_ID = /\bshow (\S+)/;
/** The title of a record, a Note or a deferred item starts with its type and its marks: `fact (closed): …`. */
const TYPED_TITLE = /^(\w+)(?: \(([^)]*)\))?: (.*)$/s;

/** A hit in the list: what names it, and for a Task the place in its Task Record, which names no command. */
function hitItem({ kind, title, ref, task, record }: Hit): Item {
	if (task) return { state: kind, id: task, text: title.replace(`Task ${task} `, ''), more: [['in', ref]] };
	const [, type, marks, summary] = (record || kind === 'note' || kind === 'deferred') ? (TYPED_TITLE.exec(title) ?? []) : [];
	if (!type) return { state: kind, id: ref, text: title };
	return { state: type, id: record?.id ?? SHOWN_ID.exec(ref)![1]!, text: `${marks ? `(${marks}) ` : ''}${summary}` };
}

/** How the hits are read in full. */
const readLines = (hits: readonly Hit[]): string[] => [
	...(hits.some(({ record }) => record) ? ['Read a record: kalfa memory show <id>'] : []),
	...(hits.some(({ kind }) => kind === 'note') ? ['Read a Note: kalfa planner note show <id>'] : []),
	...(hits.some(({ kind }) => kind === 'deferred') ? ['Read a deferred item: kalfa defer show <id>'] : []),
];

async function search(args: string[], io: Io): Promise<number> {
	const { values, positionals } = parseCommandArgs(args, { limit: { type: 'string' } }, true);
	const query = positionals.join(' ').trim();
	if (!query) throw new UsageError('give the words to search for');
	const limit = values.limit === undefined ? DEFAULT_LIMIT : Number(values.limit);
	if (!Number.isInteger(limit) || limit < 1) throw new UsageError('--limit is a whole number from 1');
	const project = loadProject(io.cwd);
	const settings = settingsOf({ project, settings: loadSettings(io.env) });
	const index = openIndex(sourceScope(project, settings, io.env));
	for (const problem of index.problems) io.err(`kalfa memory search: left out: ${problem}`);
	const hits = index.search(query, limit);
	markHitsUsed(hits, project, io.env);
	printList(io, { title: [`Found ${hits.length || 'nothing'} for "${query}"`], groups: [{ items: hits.map(hitItem) }], after: readLines(hits) });
	return 0;
}

async function lintCommand(args: string[], io: Io): Promise<number> {
	parseCommandArgs(args, {});
	const project = loadProject(io.cwd);
	const coreSettings = loadSettings(io.env);
	const findings = lintHere(project, coreSettings, settingsOf({ project, settings: coreSettings }), io.env);
	say(io, findings.length ? findings.map(findingLine).join('\n') : 'no findings');
	// The lint reports; it never fails a run, and it never hides a record.
	return 0;
}

async function migrateCommand(args: string[], io: Io): Promise<number> {
	const { values } = parseCommandArgs(args, { 'dry-run': { type: 'boolean' } });
	const project = requireProject(io);
	const days = settingsOf({ project, settings: loadSettings(io.env) })['window-days'];
	const dryRun = values['dry-run'] === true;
	const result = dryRun ? migrationPlan(project, days, io.env) : migrate(project, days, io.env);
	say(io, migrationLines(result, dryRun).join('\n'));
	return result.failure ? 1 : 0;
}

export function memoryCommand(): ModuleCommands {
	return commandGroup({
		name: 'memory',
		summary: 'What was learned and decided: search, list, show',
		gone: { inbox: 'the inbox is gone (ADR 0003): the Cleanup at Task close writes the findings as records, and no Memory candidate waits' },
		commands: [
			{ name: 'search', audience: 'person', summary: 'Search the records, the Task Records and the docs', usage: '<words> [--limit <n>]', options: [['--limit', `how many to show; ${DEFAULT_LIMIT} when not given`]], run: search },
			...recordCommands,
			promoteCommand,
			{ name: 'lint', audience: 'agent', summary: 'Find stale, broken and duplicate records', usage: '', run: lintCommand },
			{ name: 'migrate', audience: 'agent', summary: 'Archive the Task Records from before the Cleanup', usage: '[--dry-run]', about: 'Once per repository: the closed Task Records from before the Cleanup are marked reconciled, then those outside the Short-term window move to the archive.', run: migrateCommand },
		],
	});
}
