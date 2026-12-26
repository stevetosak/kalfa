// `kalfa sync now`: what of this machine's memory is shared with the Operator's
// other machines (ADR 0004). It is a command of the Core, since the Core places
// every read and write in one of the two homes, with or without the Module that
// carries the Shared one. `add` shares the project around it. Without --yes it
// only shows what moves: what is shared once stays in the history of the remote.
// The other subcommands are the Module's (modules/sync/command.ts), loaded when
// one of them runs.
import type { Adapter } from '../../adapters/adapter.ts';
import { type BoosterExec, type BoosterProject, boosterProjects, boosterWithin } from '../../core/booster.ts';
import { KalfaError } from '../../core/errors.ts';
import { projectKey } from '../../core/memory/home.ts';
import { isShared, type TwoHomes, twoHomes, withHomesLock } from '../../core/memory/homes.ts';
import { isEmptyShare, moveShare, planShare, type Share } from '../../core/memory/share.ts';
import { leavingNotes } from '../../core/planner/leaving-notes.ts';
import { mainCheckout } from '../../core/private-dir.ts';
import { loadProject } from '../../core/project.ts';
import { refreshEachHarness } from '../../core/rules/session.ts';
import { settingsPath } from '../../core/settings.ts';
import { editSettings } from '../../core/settings-edit.ts';
import { excludedBy, listShares } from '../../core/sync-list.ts';
import { knownCheckouts, MOVE_RECORDS, outsideLayer } from '../../core/task-checkouts.ts';
import { commandGroup, type ModuleCommands, parseCommandArgs, type Run } from '../command.ts';
import type { Io } from '../io.ts';
import { plural, say } from '../output.ts';
import type { Prompter } from '../prompter.ts';
import { requireProject } from '../project.ts';

/** The files of the request threads that go along with the projects `keys`; the agents Module knows them. */
export type ThreadsToShare = (homes: TwoHomes, keys: readonly string[]) => string[];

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
				say(io, `${key} is a Shared project already, and nothing of it is in the Local home`);
				return 0;
			}
			say(io, [`${key} ${listed ? 'is on the sync list' : 'goes on the sync list'}. From the Local home to the Shared one:`, ...(isEmptyShare(share) ? ['  nothing: it has no memory yet'] : shareLines(share)), ...leavingNotes(homes, share)].join('\n'));
			say(io, 'What is in the Shared home goes to every machine that syncs, and stays in its history. To share it: kalfa sync add --yes');
			return 0;
		}
		const share = withHomesLock(homes, () => {
			const share = plan();
			// The list first: what stops after it is named at the session start, and this command finishes it.
			if (!listed) editSettings(io.env, (settings) => settings.addIn(['sync-list'], key));
			if (!isEmptyShare(share)) moveShare(homes, share, key);
			return share;
		});
		say(io, [`${key} is a Shared project.${isEmptyShare(share) ? '' : ' Moved to the Shared home:'}`, ...shareLines(share)].join('\n'));
		return 0;
	};
}

/** What a command of the sync Module gets from the Core. */
interface SyncDeps {
	threadsOf: ThreadsToShare;
	outsideOf: (list: readonly string[]) => string[];
	sharedCheckouts: (hostMs?: number) => string[];
	writeRules: () => string[];
	project?: string;
	prompter?: Prompter;
	adapters: ReadonlyMap<string, Adapter>;
}

/** A command of the sync Module. */
type SyncRun = (args: string[], io: Io, deps: SyncDeps) => Promise<number>;

/** The session host's Project list, asked through `exec` where one is given. */
type Projects = (exec?: BoosterExec) => BoosterProject[] | undefined;

async function syncDeps(io: Io, adapters: ReadonlyMap<string, Adapter>, threadsOf: ThreadsToShare, projects: Projects): Promise<SyncDeps> {
	const project = loadProject(io.cwd);
	return {
		threadsOf,
		outsideOf: (list) => outsideOf(io, project?.root, projects, list),
		sharedCheckouts: (hostMs) => sharedMains(io, project?.root, hostMs === undefined ? projects : () => projects(boosterWithin(hostMs))),
		writeRules: () => refreshEachHarness(io.env, adapters.values()).problems,
		project: project && projectKey(project.root),
		adapters,
		prompter: process.stdin.isTTY && process.stdout.isTTY ? (await import('../prompter.ts')).inquirerPrompter : undefined,
	};
}

/** The Module's work, loaded when one of its commands runs. */
export interface SyncLoaders {
	commands: () => Promise<Record<string, SyncRun>>;
	machines: () => Promise<SyncRun>;
	/** `run` and `state`, for a program. */
	program: () => Promise<{ run: SyncRun; state: SyncRun }>;
	away: () => Promise<SyncRun>;
	pickup: () => Promise<SyncRun>;
}

/**
 * The branch of the sync Module. With the Module off, the commands that need no
 * remote still run: they share a project, carry the home in a file, or turn the Module on.
 */
export function syncCommand(adapters: ReadonlyMap<string, Adapter>, threadsToShare: ThreadsToShare, load: SyncLoaders, projects: Projects = boosterProjects): ModuleCommands {
	const run = (loadRun: () => Promise<SyncRun>): Run => async (args, io) => (await loadRun())(args, io, await syncDeps(io, adapters, threadsToShare, projects));
	const ofModule = (name: string): Run => run(async () => (await load.commands())[name]!);
	return commandGroup({
		name: 'sync',
		summary: 'Share the memory with your other machines',
		commands: [
			{ name: 'now', audience: 'person', summary: 'Sync at once, and finish a repaired merge', usage: '', old: [{ name: 'sync' }], runsOff: true, sends: true, run: ofModule('') },
			{ name: 'init', audience: 'person', summary: 'Start to sync on this machine', usage: '[--remote <url>] [--key <file>] [--share <pattern>]... [--copy-to <folder>] [--yes]',
				about: 'It shows how this machine starts, and changes nothing without --yes.',
				options: [
					['--remote', 'the private repository for the Shared home, as an ssh URL'],
					['--key', 'the file of the ssh key that opens it'],
					['--share', 'the projects to share, once for each pattern; one that starts with ! keeps a project here'],
					['--copy-to', 'writes what would be shared into a folder, to read it first'],
					['--yes', 'does what was shown'],
				], runsOff: true, sends: true, run: ofModule('init') },
			{ name: 'add', audience: 'person', summary: 'Share this project too', usage: '[--yes]', about: 'It shows what of this project moves to the Shared home.', options: [['--yes', 'moves it']], runsOff: true, sends: true, run: add(threadsToShare) },
			{ name: 'machines', audience: 'person', summary: 'The machines, the one in use and the work on each', usage: '[--json]', about: 'It answers from what this machine knows, and never asks the remote.', runsOff: true, sends: true, run: run(load.machines) },
			{ name: 'away', audience: 'person', summary: 'Send all of it now, before you leave this machine', usage: '', about: 'It sends the memory and the unfinished code, and names the code that is on this machine alone.', old: [{ name: 'away' }], sends: true, run: run(load.away) },
			{ name: 'pickup', audience: 'person', summary: 'Go on here with the unfinished code of another machine', usage: '[<task or branch>] [--from <machine>]', about: 'The commits and the edits come into a worktree. Without a name it shows what there is.', old: [{ name: 'pickup' }], run: run(load.pickup) },
			{ name: 'forget', audience: 'person', summary: 'Take a machine that is gone off the remote', usage: '<machine> [--yes]', about: 'For a machine that is gone or has another name now. Its memory stays.', options: [['--yes', 'takes what it says of itself off the remote']], sends: true, run: ofModule('forget') },
			{ name: 'drop', audience: 'person', summary: 'Take the repair of a merge back', usage: '', about: 'The next sync merges again.', runsOff: true, sends: true, run: ofModule('drop') },
			{ name: 'export', audience: 'person', summary: 'Write the Shared home into a git bundle', usage: '<file>', runsOff: true, sends: true, run: ofModule('export') },
			{ name: 'import', audience: 'person', summary: 'Merge a git bundle into the Shared home', usage: '<file>', runsOff: true, sends: true, run: ofModule('import') },
			{ name: 'run', audience: 'program', summary: 'Receive and send once, and say how the sync stands', usage: '[--code] [--limit <seconds>] [--json]',
				about: 'It leaves what waits for a person as it is: kalfa sync now finishes a repair. The exit code is 0 when a person has to act, too.',
				options: [
					['--code', 'sends unfinished code of every checkout of the Shared projects, edited by hand too'],
					['--limit', 'how long it takes at the most, and waits for another sync; without it that one is not waited for'],
				], runsOff: true, sends: true, run: run(async () => (await load.program()).run) },
			{ name: 'state', audience: 'program', summary: 'How the sync stands, without a network', usage: '[--json]', runsOff: true, run: run(async () => (await load.program()).state) },
			{ name: 'background', audience: 'program', summary: 'Send what waits, in a process of its own', usage: '[--idle]', runsOff: true, sends: true, run: ofModule('background') },
		],
	});
}
