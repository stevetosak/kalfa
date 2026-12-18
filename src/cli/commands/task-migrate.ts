// `kalfa planner task migrate`: moves the Task Records of this repository into the
// Memory home and, with --back, out of it again (src/core/task-migration.ts).
import { mainCheckout, statePath } from '../../core/private-dir.ts';
import { planBack, takeBack, type WayBack } from '../../core/task-migration-back.ts';
import { finishMove, type LayerMove, moveLayer, moveTasks, type NameThreadSessions, planLayerMove, planMove, strayFiles, type TaskMove } from '../../core/task-migration.ts';
import { readPlace, tasksLayer } from '../../core/task-store.ts';
import { parseCommandArgs } from '../command.ts';
import type { Io } from '../io.ts';
import { requireProject } from '../project.ts';

const DRY_RUN = 'Nothing is changed yet';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const indented = (lines: readonly string[]) => lines.map((line) => `  ${line}`);
const contents = ({ records, checkpoints }: TaskMove) => `${plural(records, 'Task Record')} and ${plural(checkpoints, 'Checkpoint')}`;

export async function migrateTasks(nameThreads: NameThreadSessions, args: string[], io: Io): Promise<number> {
	const { values } = parseCommandArgs(args, { 'dry-run': { type: 'boolean' }, back: { type: 'boolean' } });
	const main = mainCheckout(requireProject(io).root);
	const say = (lines: string[]) => (io.out(lines.join('\n')), 0);
	if (values.back) return say(values['dry-run'] ? backPlan(main, planBack(io.env, main)) : backDone(main, takeBack(io.env, main)));
	if (readPlace(io.env, main)) return say(placed(io.env, main, values['dry-run'] === true));
	if (values['dry-run']) {
		const move = planMove(io.env, main, nameThreads);
		return say(move ? movePlan(main, move) : nothingToMove(io.env, main));
	}
	const result = moveTasks(io.env, main, nameThreads);
	if (!result) return say(nothingToMove(io.env, main));
	const { move, backup, stayed, stopped } = result;
	return say([
		...(stopped ? [`An earlier run stopped half-way (${stopped.at}); it was taken back first.`] : []),
		`Moved ${contents(move)} of ${main} to ${move.layer.dir}`,
		`Every kalfa command reads them there now. The backup stays until you remove it: ${backup.dir}`,
		...(stayed.length ? [`These changed while the move ran, so they stay in ${statePath(main)}:`, ...indented(stayed)] : []),
		'The way back: kalfa planner task migrate --back --dry-run, then kalfa planner task migrate --back',
	]);
}

const nothingToMove = (env: NodeJS.ProcessEnv, main: string): string[] => [`${main} has no Task Record in ${statePath(main, 'tasks')}, so there is nothing to move: its records are in ${tasksLayer(env, main).dir}`];

const movePlan = (main: string, move: TaskMove): string[] => [
	`${contents(move)} of ${main} go to ${move.layer.dir}:`,
	...indented(move.lines),
	`${DRY_RUN}. To move them, with a backup that stays: kalfa planner task migrate`,
];

/** A repository whose records are in the home: what an earlier move left, a new project key, or nothing. */
function placed(env: NodeJS.ProcessEnv, main: string, dryRun: boolean): string[] {
	if (!dryRun) finishMove(env, main);
	const strays = strayFiles(main);
	const moved = dryRun ? planLayerMove(env, main) : moveLayer(env, main);
	const { key, since } = readPlace(env, main)!;
	return [
		moved ? layerLine(moved, dryRun) : `The Task Records of ${key} are in the Memory home since ${since}: ${tasksLayer(env, main).dir}`,
		...(strays.length ? [dryRun ? 'In the old place, which no command reads (a run removes what the backup has too):' : 'In the old place, which no command reads:', ...indented(strays.map((file) => statePath(main, file)))] : []),
	];
}

const layerLine = ({ from, to, files }: LayerMove, dryRun: boolean): string => `${dryRun ? `${DRY_RUN}: ` : ''}${plural(files.length, 'file')} of the Task Records ${dryRun ? 'go' : 'went'} from ${from.label} to ${to.label}, the project key this repository has now`;

const changedSince = ({ files }: WayBack): string[] => {
	const later = files.filter((file) => file.later).map(({ file }) => file);
	return later.length ? [`${plural(files.length - later.length, 'file')} as before the move; written since, so as it is now:`, ...indented(later)] : [`${plural(files.length, 'file')}, each as before the move`];
};

function backPlan(main: string, back: WayBack): string[] {
	return [`From the Memory home back to ${statePath(main)}, with the backup ${back.backup.dir}:`, ...changedSince(back), `${DRY_RUN}. To take them back: kalfa planner task migrate --back`];
}

function backDone(main: string, back: WayBack): string[] {
	if (!back.files.length) return [`The move that stopped half-way is taken back; the Task Records of ${main} never left ${statePath(main)}`];
	return [`Back in ${statePath(main)}:`, ...changedSince(back), `The backup stays: ${back.backup.dir}`];
}
