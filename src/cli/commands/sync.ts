// `kalfa sync`: what of this machine's memory is shared with the Operator's
// other machines (ADR 0004). It is a command of the Core, since the Core places
// every read and write in one of the two homes, with or without the Module that
// carries the Shared one. `add` shares the project around it. Without --yes it
// only shows what moves: what is shared once stays in the history of the remote.
import { KalfaError } from '../../core/errors.ts';
import { projectKey } from '../../core/memory/home.ts';
import { isShared, type TwoHomes, twoHomes, withHomesLock } from '../../core/memory/homes.ts';
import { isEmptyShare, moveShare, planShare, type Share } from '../../core/memory/share.ts';
import { settingsPath } from '../../core/settings.ts';
import { editSettings } from '../../core/settings-edit.ts';
import { excludedBy } from '../../core/sync-list.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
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

function add(threadsToShare: ThreadsToShare) {
	return async (args: string[], io: Io): Promise<number> => {
		const { values } = parseCommandArgs(args, { yes: { type: 'boolean' } });
		const key = projectKey(requireProject(io).root);
		const homes = homesHere(io);
		const excluded = excludedBy(homes.list, key);
		if (excluded) throw new KalfaError(`the sync list keeps ${key} on this machine with '${excluded}'; take that pattern out of ${settingsPath(io.env)} first`);
		const listed = isShared(io.env, key);
		const plan = (): Share => planShare(homes, { keys: [key], threads: threadsToShare(homes, [key]) });

		if (!values.yes) {
			const share = plan();
			if (listed && isEmptyShare(share)) {
				io.out(`${key} is a Shared project already, and nothing of it is in the Local home`);
				return 0;
			}
			io.out([`${key} ${listed ? 'is on the sync list' : 'goes on the sync list'}. From the Local home to the Shared one:`, ...(isEmptyShare(share) ? ['  nothing: it has no memory yet'] : shareLines(share))].join('\n'));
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

export function syncCommand(threadsToShare: ThreadsToShare): Command {
	const subcommands: Record<string, (args: string[], io: Io) => Promise<number>> = { add: add(threadsToShare) };
	return {
		summary: "Share this project's memory with the Operator's other machines: put it on the sync list and move it to the Shared home",
		usage: 'kalfa sync add [--yes]   (shows what moves; --yes moves it)',
		async run(args, io) {
			const [sub, ...rest] = args;
			const run = sub && Object.hasOwn(subcommands, sub) ? subcommands[sub] : undefined;
			if (!run) throw new UsageError(sub ? `unknown subcommand '${sub}'` : 'give a subcommand');
			return run(rest, io);
		},
	};
}
