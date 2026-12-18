// `kalfa planner note migrate`: moves booster's cards and topics and the deferred
// items to Notes, and with --back out of them again (ADR 0006,
// src/core/planner/note-move.ts). Without --yes it shows what would move and
// changes nothing. It prints counts and ids; the titles, which are the
// Operator's, only with --titles.
import { KalfaError } from '../../core/errors.ts';
import { type Place, placeOfProject } from '../../core/memory/homes.ts';
import { oneLine } from '../../core/one-line.ts';
import { loadProject } from '../../core/project.ts';
import { NOTE_STATES } from '../../core/planner/note.ts';
import { type Counts, countsOf } from '../../core/planner/note-home.ts';
import { type HomeBack, takeNotesBack } from '../../core/planner/note-move-back.ts';
import { boardIdsIn, type HomeMove, isToMove, type MovePlan, moveToNotes, planMove, unknownReady } from '../../core/planner/note-move.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';

const NAME = 'kalfa planner note migrate';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const statesLine = ({ states }: Counts) => NOTE_STATES.map((state) => `${states[state]} ${state}`).join(', ');

/** `--machine <booster's name>=<kalfa's name>`, as often as needed. */
function machinesIn(values: readonly string[]): Map<string, string> {
	return new Map(
		values.map((value) => {
			const at = value.lastIndexOf('=');
			if (at < 1 || at === value.length - 1) throw new UsageError("--machine is <the name on the card>=<kalfa's name of that machine>");
			return [value.slice(0, at), value.slice(at + 1)];
		}),
	);
}

/** The homes that the session reads; a run that writes takes all of them, so it is in no repository where there are two. */
function homesFrom(io: Io, isWrite: boolean): Place['reads'] {
	const here = placeOfProject(io.env, loadProject(io.cwd));
	if (isWrite && (here.kind === 'shared' || (here.kind === 'local' && loadProject(io.cwd)))) throw new KalfaError('it changes the Shared and the Local home, which no session in a project does (ADR 0004): run this outside every repository');
	return here.reads;
}

const titlesOf = ({ converted }: HomeMove): string[] => converted.flatMap(({ note }) => (note ? [`    ${note.id} (${note.state}): ${note.title ?? oneLine(note.words?.[0]?.text ?? '', 80)}`] : []));

function homeLines(move: HomeMove, withTitles: boolean): string[] {
	if (!isToMove(move)) return [`${move.home}: nothing to move`];
	const from = move.converted.map(({ from }) => from);
	const items = from.filter(({ path }) => path.endsWith('.md')).length;
	const { notes, topics } = countsOf(from);
	const stopped = move.open && move.open.state !== 'moved' ? [`  an earlier run stopped half-way; this goes on from there, with its backup ${move.open.dir}`] : [];
	return [`${move.home}: ${plural(notes - items, 'card')}, ${plural(topics, 'topic')} and ${plural(items, 'deferred item')}`, ...stopped, `  Notes after it: ${statesLine(countsOf(move.work))}`, ...(withTitles ? titlesOf(move) : [])];
}

function planLines(plan: MovePlan, withTitles: boolean): string[] {
	const ids = new Set(plan.names.board.ids);
	return [
		...plan.homes.flatMap((move) => homeLines(move, withTitles)),
		...[...plan.machines].map(([board, kalfa]) => `The machine ${board} of the cards is ${kalfa} for kalfa`),
		...plan.unknown.map(({ name, ready, others }) => `The machine ${name} of ${plural(ready.length + others, 'card')} is not known to kalfa; the name stays as it is, or say which one it is with --machine ${name}=<kalfa's name>`),
		...(plan.unexplained.length ? [`No commit says what became of ${plan.unexplained.join(', ')}`] : []),
		...plan.behind.map((name) => `The kalfa of ${name} does not read Notes yet. That holds nothing up: it keeps its last state and works on there, and joins when it is upgraded and syncs; a card that it changed until then is joined by hand`),
		`booster keeps something on this machine for ${plural(ids.size, 'card')}, ${boardIdsIn(plan).length} of them in these homes`,
	];
}

function dryRun(io: Io, told: ReadonlyMap<string, string>, withTitles: boolean): number {
	const plan = planMove(io.env, homesFrom(io, false), told);
	const problems = [...plan.problems, ...unknownReady(plan)];
	io.out([...planLines(plan, withTitles), 'Nothing is changed.', ...(problems.length ? ['It cannot run yet:', ...problems.map((problem) => `  ${problem}`)] : plan.homes.some(isToMove) ? [`To move them, with a backup that stays, close the board and run ${NAME} --yes`] : [])].join('\n'));
	return 0;
}

function move(io: Io, told: ReadonlyMap<string, string>, withTitles: boolean): number {
	const { plan, backups } = moveToNotes(io.env, homesFrom(io, true), told);
	io.out([...planLines(plan, withTitles), ...(backups.length ? ['Moved, and read again: the ids, the states, the words with their times and the topics are the same.', ...backups.map((dir) => `The backup stays on this machine: ${dir}`), `The way back: ${NAME} --back`] : [])].join('\n'));
	return 0;
}

const backLines = ({ home, backup, restored, converted, work }: HomeBack): string[] => [
	`${home}: ${plural(restored.length, 'file')} as before the move, ${converted.length} changed or new since and written in the old form`,
	`  in it now, as Notes: ${statesLine(countsOf(work))}`,
	...(backup ? [`  the backup stays: ${backup.dir}`] : []),
];

function back(io: Io): number {
	const homes = takeNotesBack(io.env, homesFrom(io, true));
	io.out(homes.length ? homes.flatMap(backLines).join('\n') : 'No home has Notes in their own form, so there is nothing to take back');
	return 0;
}

export const migrateCommand: Command = {
	name: 'migrate',
	audience: 'person',
	summary: 'Move the cards and deferred items to Notes, or back',
	usage: "[--yes | --back] [--machine <name on the card>=<kalfa's name>]… [--titles]   (without --yes or --back it only shows what would move)",
	async run(args, io) {
		const { values } = parseCommandArgs(args, { yes: { type: 'boolean' }, back: { type: 'boolean' }, titles: { type: 'boolean' }, machine: { type: 'string', multiple: true } });
		if (values.back) {
			if (values.yes || values.machine) throw new UsageError('--back takes no other option: it goes by the backup');
			return back(io);
		}
		const told = machinesIn(values.machine ?? []);
		return values.yes ? move(io, told, values.titles === true) : dryRun(io, told, values.titles === true);
	},
};
