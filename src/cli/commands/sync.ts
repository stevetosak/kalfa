// `kalfa sync`: what of this machine's memory is shared with the Operator's
// other machines (ADR 0004). It is a command of the Core, since the Core places
// every read and write in one of the two homes, with or without the Module that
// carries the Shared one. `add` shares the project around it. Without --yes it
// only shows what moves: what is shared once stays in the history of the remote.
// The other subcommands are the Module's (modules/sync/command.ts), loaded when
// one of them runs.
import type { Adapter } from '../../adapters/adapter.ts';
import { type BoosterProject, boosterProjects } from '../../core/booster.ts';
import { KalfaError } from '../../core/errors.ts';
import { projectKey } from '../../core/memory/home.ts';
import { isShared, type TwoHomes, twoHomes, withHomesLock } from '../../core/memory/homes.ts';
import { isEmptyShare, leavingNotes, moveShare, planShare, type Share } from '../../core/memory/share.ts';
import { mainCheckout } from '../../core/private-dir.ts';
import { loadProject } from '../../core/project.ts';
import { refreshEachHarness } from '../../core/rules/session.ts';
import { settingsPath } from '../../core/settings.ts';
import { editSettings } from '../../core/settings-edit.ts';
import { excludedBy, listShares } from '../../core/sync-list.ts';
import { knownCheckouts, MOVE_RECORDS, outsideLayer } from '../../core/task-checkouts.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import type { Prompter } from '../prompter.ts';
import { requireProject } from '../project.ts';

/** The files of the request threads that go along with the projects `keys`; the requests Module knows them. */
export type ThreadsToShare = (homes: TwoHomes, keys: readonly string[]) => string[];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What is in a layer's folder, by the first part of each path: its records lie at the top. */
function layerLines(files: readonly string[]): string[] {
	const counts = new Map<string, number>();
	for (const file of files) {
		const kind = file.includes('/') ? file.slice(0, file.indexOf('/')) : 'records';
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
	}
	return [...counts].map(([kind, n]) => `  its layer, ${kind}: ${plural(n, 'file')}`);
}

function shareLines({ layers, registry, threads }: Share): string[] {
	return [...layers.flatMap(({ files }) => layerLines(files)), ...(registry?.names ?? []).map((name) => `  its Agent ${name}, in the registry`), ...threads.map((file) => `  a request thread: ${file}`)];
}

/** The two homes; refused on a machine that has not chosen what it shares. */
function homesHere(io: Io): TwoHomes {
	const homes = twoHomes(io.env);
	if (!homes) throw new KalfaError(`this machine has no sync list, so it has one Memory home and shares nothing; the list comes first (sync-list: in ${settingsPath(io.env)})`);
	return homes;
}

/** A project's Task Records go along with its layer, so they have to be in it. */
function refuseOutside(env: NodeJS.ProcessEnv, root: string, key: string): void {
	const where = outsideLayer(env, mainCheckout(root));
	if (where) throw new KalfaError(`the Task Records of ${key} are ${where}, so they would not go along; move them first: ${MOVE_RECORDS}`);
}

/** The main checkouts that kalfa knows here: the one around the command, those of the session host, and those with Task Records. */
const mainsHere = (io: Io, root: string | undefined, projects: () => BoosterProject[] | undefined): string[] => knownCheckouts(io.env, [...(root ? [root] : []), ...(projects() ?? []).map(({ dir }) => dir)]);

/** Those of the Shared projects. A session host that gives no list takes nothing from the others. */
function sharedMains(io: Io, root: string | undefined, projects: () => BoosterProject[] | undefined): string[] {
	const listed = () => {
		try {
			return projects();
		} catch (error) {
			if (!(error instanceof KalfaError)) throw error;
			io.err(`kalfa: only the repositories with Task Records are looked at: ${error.message.trim()}`);
			return undefined;
		}
	};
	return mainsHere(io, root, listed).filter((main) => isShared(io.env, projectKey(main)));
}

/** Where the Task Records are not in the layer of their project, for every project that a sync list names, one line for each repository. */
function outsideOf(io: Io, root: string | undefined, projects: () => BoosterProject[] | undefined, list: readonly string[]): string[] {
	return mainsHere(io, root, projects).filter((main) => listShares(list, projectKey(main))).flatMap((main) => {
		const where = outsideLayer(io.env, main);
		return where ? [`${projectKey(main)}, in ${main}: ${where}`] : [];
	});
}

function add(threadsToShare: ThreadsToShare) {
	return async (args: string[], io: Io): Promise<number> => {
		const { values } = parseCommandArgs(args, { yes: { type: 'boolean' } });
		const { root } = requireProject(io);
		const key = projectKey(root);
		const homes = homesHere(io);
		const excluded = excludedBy(homes.list, key);
		if (excluded) throw new KalfaError(`the sync list keeps ${key} on this machine with '${excluded}'; take that pattern out of ${settingsPath(io.env)} first`);
		refuseOutside(io.env, root, key);
		const listed = isShared(io.env, key);
		const plan = (): Share => planShare(homes, { keys: [key], threads: threadsToShare(homes, [key]) });

		if (!values.yes) {
			const share = plan();
			if (listed && isEmptyShare(share)) {
				io.out(`${key} is a Shared project already, and nothing of it is in the Local home`);
				return 0;
			}
			io.out([`${key} ${listed ? 'is on the sync list' : 'goes on the sync list'}. From the Local home to the Shared one:`, ...(isEmptyShare(share) ? ['  nothing: it has no memory yet'] : shareLines(share)), ...leavingNotes(homes.local, share)].join('\n'));
			io.out('What is in the Shared home goes to every machine that syncs, and stays in its history. To share it: kalfa sync add --yes');
			return 0;
		}
		const share = withHomesLock(homes, () => {
			const share = plan();
			// The list first: what stops after it is named at the session start, and this command finishes it.
			if (!listed) editSettings(io.env, (settings) => settings.addIn(['sync-list'], key));
			if (!isEmptyShare(share)) moveShare(homes, share, key);
			return share;
		});
		io.out([`${key} is a Shared project.${isEmptyShare(share) ? '' : ' Moved to the Shared home:'}`, ...shareLines(share)].join('\n'));
		return 0;
	};
}

/** What a command of the sync Module gets from the Core. */
interface SyncDeps {
	threadsOf: ThreadsToShare;
	outsideOf: (list: readonly string[]) => string[];
	sharedCheckouts: () => string[];
	writeRules: () => string[];
	project?: string;
	prompter?: Prompter;
	adapters: ReadonlyMap<string, Adapter>;
}

/** A command of the sync Module; it runs with the Module off too, since it is what turns it on. */
type SyncRun = (args: string[], io: Io, deps: SyncDeps) => Promise<number>;

async function syncDeps(io: Io, adapters: ReadonlyMap<string, Adapter>, threadsOf: ThreadsToShare, projects: () => BoosterProject[] | undefined): Promise<SyncDeps> {
	const project = loadProject(io.cwd);
	return {
		threadsOf,
		outsideOf: (list) => outsideOf(io, project?.root, projects, list),
		sharedCheckouts: () => sharedMains(io, project?.root, projects),
		writeRules: () => refreshEachHarness(io.env, adapters.values()).problems,
		project: project && projectKey(project.root),
		adapters,
		prompter: process.stdin.isTTY && process.stdout.isTTY ? (await import('../prompter.ts')).inquirerPrompter : undefined,
	};
}

/** The subcommands of the Module; `background` is what its events start, so the usage does not name it. */
const WORDS = ['init', 'drop', 'export', 'import', 'forget', 'background'];

export function syncCommand(adapters: ReadonlyMap<string, Adapter>, threadsToShare: ThreadsToShare, { loadCommands, loadMachines }: { loadCommands: () => Promise<Record<string, SyncRun>>; loadMachines: () => Promise<SyncRun> }, projects: () => BoosterProject[] | undefined = boosterProjects): Command {
	const addHere = add(threadsToShare);
	return {
		summary: "Share this machine's memory with the Operator's other machines: start, sync at once or finish a repaired merge, share one more project, and name the machines",
		usage: [
			'kalfa sync   (syncs the Shared home now, and finishes a repaired merge)',
			'kalfa sync init [--remote <url>] [--key <file>] [--share <pattern>]... [--copy-to <folder>] [--yes]   (shows how this machine starts; --yes does it)',
			'kalfa sync add [--yes]   (shows what of this project moves to the Shared home; --yes moves it)',
			'kalfa sync machines [--json]   (the machines that share the memory, the one in use, and what is in work on each; never asks the remote)',
			'kalfa sync forget <machine> [--yes]   (takes what a machine says of itself off the remote: for one that is gone or has another name now)',
			'kalfa sync drop   (takes a repair back; the next sync merges again)',
			'kalfa sync export <file>   (writes the Shared home into a git bundle)',
			'kalfa sync import <file>   (merges one)',
		].join('\n'),
		async run(args, io) {
			const [sub = '', ...rest] = args;
			if (sub === 'add') return addHere(rest, io);
			const deps = () => syncDeps(io, adapters, threadsToShare, projects);
			if (sub === 'machines') return (await loadMachines())(rest, io, await deps());
			if (sub && !WORDS.includes(sub)) throw new UsageError(`unknown subcommand '${sub}'`);
			return (await loadCommands())[sub]!(rest, io, await deps());
		},
	};
}

/** `kalfa pickup`, the Module's too (modules/sync/pickup.ts). */
export function pickupCommand(adapters: ReadonlyMap<string, Adapter>, threadsToShare: ThreadsToShare, loadPickup: () => Promise<SyncRun>, projects: () => BoosterProject[] | undefined = boosterProjects): Command {
	return {
		summary: 'Go on here with the unfinished code of another machine: its commits and edits come into a worktree; without a name, list what there is',
		usage: 'kalfa pickup [<task or branch>] [--from <machine>]',
		run: async (args, io) => (await loadPickup())(args, io, await syncDeps(io, adapters, threadsToShare, projects)),
	};
}

/** `kalfa away`, the Module's too (modules/sync/away.ts). */
export function awayCommand(adapters: ReadonlyMap<string, Adapter>, threadsToShare: ThreadsToShare, loadAway: () => Promise<SyncRun>, projects: () => BoosterProject[] | undefined = boosterProjects): Command {
	return {
		summary: 'Before you leave this machine: send its memory and its unfinished code to the others at once, and name the code that is here alone',
		usage: 'kalfa away',
		run: async (args, io) => (await loadAway())(args, io, await syncDeps(io, adapters, threadsToShare, projects)),
	};
}
