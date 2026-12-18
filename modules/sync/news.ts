// What became of a Shared project's work on another machine while the Operator
// was away from this one (ADR 0004): the Tasks of workers and orchestrators that
// closed there since the last session here. A record can come in long after it
// closed, so what is new is found from the commit that the Shared home was at
// in that session, and not from a clock. Only a session that the Operator talks
// to counts as one, or a worker's start would use the news up.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { KalfaError } from '../../src/core/errors.ts';
import { thisMachine } from '../../src/core/machine-name.ts';
import { projectLayerOfKey } from '../../src/core/memory/home.ts';
import { oneLine } from '../../src/core/one-line.ts';
import { parseRecord, type TaskRecord, verdictOf } from '../../src/core/task-record.ts';
import { writeWhole } from '../../src/core/whole-file.ts';
import type { Git } from './git-run.ts';
import { type Change, changesBetween, commitOf, homeGit, readBlobs } from './home-git.ts';
import { seenPath } from './sync-folder.ts';

/** The Tasks that the lines name. */
const SHOWN = 3;
const GOAL_MAX = 160;

/** The machine a Task was worked on: that of the session that has it, else of its last Section. */
const machineOf = ({ header: { session, starter }, sections }: TaskRecord): string | undefined => session?.machine ?? starter?.machine ?? sections.at(-1)?.machine;

function recordOf(text: Buffer | undefined, path: string): TaskRecord | undefined {
	if (!text) return undefined;
	try {
		return parseRecord(text.toString('utf8'), path, path.slice(path.lastIndexOf('/') + 1, -'.md'.length));
	} catch (error) {
		// One that cannot be read is named where the Task Records are.
		if (error instanceof KalfaError) return undefined;
		throw error;
	}
}

/** The Tasks of workers and orchestrators that closed on another machine between two commits of the home. */
function closedBetween(git: Git, from: string, to: string, project: string, here: string | undefined): TaskRecord[] {
	const folder = `${projectLayerOfKey('', project).dir.replace(/^\//, '')}/tasks/`;
	const changes = changesBetween(git, from, to).filter(({ path, blob }) => blob && path.startsWith(folder) && path.endsWith('.md'));
	const texts = readBlobs(git, changes.flatMap(({ blob, was }: Change) => [blob, was].filter((name) => name !== undefined)));
	return changes.flatMap(({ path, blob, was }) => {
		const record = recordOf(texts.get(blob!), path);
		if (record?.header.status !== 'closed' || !(record.header.starter || record.header.thread || record.header.parts)) return [];
		if (was && recordOf(texts.get(was), path)?.header.status === 'closed') return [];
		const machine = machineOf(record);
		return machine && machine !== here ? [record] : [];
	});
}

/** The lines on the Tasks that closed elsewhere since this was last asked for `project`, which this call notes; none the first time. */
export function closedElsewhere(env: NodeJS.ProcessEnv, home: string, project: string): string[] {
	const git = homeGit(home);
	const head = commitOf(git, 'HEAD');
	if (!head) return [];
	const path = seenPath(home, project);
	const seen = existsSync(path) ? commitOf(git, readFileSync(path, 'utf8').trim()) : undefined;
	if (seen === head) return [];
	mkdirSync(dirname(path), { recursive: true });
	writeWhole(path, `${head}\n`);
	const closed = seen ? closedBetween(git, seen, head, project, thisMachine(env)) : [];
	if (!closed.length) return [];
	const lines = closed.slice(0, SHOWN).map((record) => `- ${record.id} on ${machineOf(record)} (Done when ${verdictOf(record)}): ${oneLine(record.header.goal, GOAL_MAX)}`);
	return [`Closed on another machine since the last session here (kalfa planner task show --handoff --task <id>):`, ...lines, ...(closed.length > SHOWN ? [`- … and ${closed.length - SHOWN} more`] : [])];
}
