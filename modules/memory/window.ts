// The Short-term window (ADR 0003). A closed Task Record stays beside the open
// ones, with its Checkpoints, while open work may still need it: while its Plan
// is open, while an open Task Record names it, or while it closed fewer than N
// Active days ago, so the days a project lies idle do not age it. A record
// leaves only after its Cleanup (reconciled); leaving moves it and its
// Checkpoints to the archive in the project's layer, where search still finds
// it. The records of a repository that still has them in `.kalfa/` leave for
// the layer's `tasks/` and `checkpoints/`, which are their archive.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { activeDays } from '../../src/core/active-days.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { commitHome, type Layer, layerCheckpointsDir, layerTasksDir } from '../../src/core/memory/home.ts';
import { isOpenPlan, parsePlan } from '../../src/core/plans.ts';
import type { Project } from '../../src/core/project.ts';
import type { TaskRecord } from '../../src/core/task-record.ts';
import { archiveChange, changeStore, listRecords, markdownIn, readRecordOf, type TaskStore, tasksLayer } from '../../src/core/task-store.ts';

/** Why a Task Record stays in the repository; a record with none leaves for the archive. */
export type StayReason = 'open' | 'not reconciled' | 'plan open' | 'named by an open Task' | 'recent';

/** What the window reads about the repository. */
export interface WindowFacts {
	/** Whether the Plan at this path (from the repository root) is open. */
	planOpen: (path: string) => boolean;
	/** The text of each open Task Record. */
	openTexts: readonly string[];
	/** The repository's Active days, sorted. */
	activeDays: readonly string[];
	/** How many Active days after its close day a closed record stays. */
	days: number;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` names the Task `id` as a whole word: a Task id is letters, digits, `_` and `-`. */
export const namesTask = (text: string, id: string): boolean => new RegExp(`(?<![\\w-])${escapeRegExp(id)}(?![\\w-])`).test(text);

/** Why the record stays in the repository, or `undefined` when it is outside the window. */
export function stayReason(record: TaskRecord, facts: WindowFacts): StayReason | undefined {
	const { header } = record;
	if (header.status === 'open') return 'open';
	if (!header.reconciled) return 'not reconciled';
	if (header.plan && facts.planOpen(header.plan)) return 'plan open';
	if (facts.openTexts.some((text) => namesTask(text, record.id))) return 'named by an open Task';
	const closed = header.closed ?? header.started;
	if (facts.activeDays.filter((day) => day > closed).length < facts.days) return 'recent';
	return undefined;
}

/** Whether the Plan page at `path` is open. A page that is gone holds nothing open; a broken one keeps its records until it is fixed. */
function planIsOpen(root: string, path: string): boolean {
	const file = join(root, path);
	if (!existsSync(file)) return false;
	try {
		const plan = parsePlan(readFileSync(file, 'utf8'), path);
		return plan !== undefined && isOpenPlan(plan);
	} catch (error) {
		if (error instanceof KalfaError) return true;
		throw error;
	}
}

function windowFacts(root: string, records: readonly TaskRecord[], days: number, env: NodeJS.ProcessEnv): WindowFacts {
	return {
		planOpen: (path) => planIsOpen(root, path),
		openTexts: records.filter((r) => r.header.status === 'open').map((r) => readFileSync(r.path, 'utf8')),
		activeDays: activeDays(root, env),
		days,
	};
}

/** The records among the repository's `records` that are outside the window. */
export function outsideWindow(root: string, records: readonly TaskRecord[], days: number, env: NodeJS.ProcessEnv): TaskRecord[] {
	const facts = windowFacts(root, records, days, env);
	return records.filter((record) => stayReason(record, facts) === undefined);
}

/**
 * Moves each Task Record outside the window, with its Checkpoints, to the
 * archive in one commit. Returns the ids of the records that left. When the
 * commit fails it throws, and every file stays. The home's lock covers the list
 * too, since two Tasks of one repository can close at once.
 */
export function archiveOutsideWindow({ root }: Project, days: number, env: NodeJS.ProcessEnv): string[] {
	return changeStore(root, env, (store) => {
		const leaving = outsideWindow(root, listRecords(root, env), days, env);
		if (!leaving.length) return [];
		const ids = leaving.map((record) => record.id);
		const layer = store.layer ?? tasksLayer(env, store.main);
		const change = store.layer ? archiveChange(layer, ids) : { write: copiesFrom(store, layer, leaving) };
		commitHome(layer.home, change, `archive ${ids.length} Task Record${ids.length === 1 ? '' : 's'} (${layer.label}): ${ids.join(', ')}`);
		if (!store.layer) {
			for (const { id, path } of leaving) {
				rmSync(path, { force: true });
				rmSync(join(store.checkpoints, id), { recursive: true, force: true });
			}
		}
		return ids;
	});
}

/** The records and their Checkpoints of a checkout that still has its own, as files of the layer. */
function copiesFrom(store: TaskStore, layer: Layer, records: readonly TaskRecord[]): { path: string; text: string }[] {
	return records.flatMap((record) => {
		const dir = join(store.checkpoints, record.id);
		return [copyOf(record, layer), ...markdownIn(dir).map((name) => ({ path: join(layerCheckpointsDir(layer), record.id, name), text: readFileSync(join(dir, name), 'utf8') }))];
	});
}

/** The copy in the layer of a closed record that its checkout still has; refused over a live record there, which another checkout of the project has in work. */
export function copyOf({ id, path }: TaskRecord, layer: Layer): { path: string; text: string } {
	if (readRecordOf(layer, id)) throw new KalfaError(`another checkout of ${layer.label} has a Task Record '${id}' in the Memory home; move the records of this one there too: kalfa planner task migrate --dry-run`);
	return { path: join(layerTasksDir(layer), `${id}.md`), text: readFileSync(path, 'utf8') };
}
