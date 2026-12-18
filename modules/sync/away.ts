// `kalfa sync away`: the Operator leaves this machine (ADR 0004). It syncs at once,
// with the result, sends the unfinished code of every checkout of the Shared
// projects, and names what goes along and what does not: code that could not go
// out, the files that git does not know, and the branches of open Tasks that
// are checked out nowhere.
import { parseCommandArgs } from '../../src/cli/command.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { samePath } from '../../src/core/same-path.ts';
import { unfinishedTasks, type UnfinishedTask } from '../../src/core/task-branches.ts';
import { MOVE_RECORDS, outsideLayer } from '../../src/core/task-checkouts.ts';
import { scanRecords } from '../../src/core/task-store.ts';
import { type StoredCheckout, storedCheckouts } from './checkout-store.ts';
import { type CodeBundle, readCodeBundle } from './code-bundle.ts';
import { codeWords, placeWords } from './code-words.ts';
import { followRules, report, type Run, sendState } from './command.ts';
import { named } from './move-worktree.ts';
import { OTHER_SYNC_MS, syncHome } from './sync.ts';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function taskLine({ id, branch, commits, files, path }: UnfinishedTask): string {
	const what = [commits ? `${plural(commits, 'commit')} not pushed` : undefined, files ? `${plural(files, 'changed or new file')} in ${path}` : undefined];
	return `  Task ${id} (${branch}): ${what.filter(Boolean).join(', ')}`;
}

/** What of a checkout stays though its code goes along. */
function staysOf({ untracked, 'left-out': leftOut }: CodeBundle): string {
	const unknown = untracked.names.length + untracked.more;
	return [
		unknown ? `; ${plural(unknown, 'file')} that git does not know ${unknown === 1 ? 'stays' : 'stay'} here: ${named(untracked.names, untracked.more)}` : '',
		leftOut.length ? `; the content of these stays here: ${named(leftOut.map(({ path, why }) => `${path} (${why})`))}` : '',
	].join('');
}

/** A checkout whose code went out. */
function goesLine({ dir, path, state }: StoredCheckout): string {
	const bundle = readCodeBundle(dir)!;
	return `  ${placeWords(state!)}, in ${path}: ${codeWords(bundle) || 'all of it is on origin'}${staysOf(bundle)}`;
}

/** A checkout whose code could not go out, with the reason. */
const stoppedLine = ({ path, state }: StoredCheckout): string => `  ${placeWords(state!)}, in ${path}: ${state!.why}`;

/** What of the repository at `main`, of a Shared project, stays on this machine and is told nowhere else. `told`: the checkouts that are. */
function stays(env: NodeJS.ProcessEnv, main: string, told: readonly StoredCheckout[]): string[] {
	const outside = outsideLayer(env, main);
	const tasks = outside ? [] : unfinishedTasks(scanRecords(main, env).records, main).filter(({ path }) => !path || !told.some((checkout) => samePath(checkout.path, path)));
	const lines = [...(outside ? [`  its Task Records, which are ${outside}; there: ${MOVE_RECORDS}`] : []), ...tasks.map(taskLine)];
	return lines.length ? [`${projectKey(main)}, in ${main}:`, ...lines] : [];
}

export const away: Run = async (args, io, { sharedCheckouts, writeRules, hostOf, ask }) => {
	parseCommandArgs(args, {});
	const result = await syncHome(io.env, { waitMs: OTHER_SYNC_MS, ask });
	if (result.outcome === 'off') throw new KalfaError('this machine does not sync, so its memory stays here: kalfa sync init shows how it starts');
	followRules(result, io, writeRules);
	const mains = sharedCheckouts();
	const isSent = await sendState(result, io, { hostOf, ask }, mains);
	const code = report(io, result);
	// When nothing went out, every Task with unfinished code is named as one that stays.
	const looked = isSent ? storedCheckouts(twoHomes(io.env)!.shared).filter(({ state }) => state && state.code !== 'done') : [];
	const goes = looked.filter(({ state }) => state!.code === 'bundle');
	if (goes.length) io.out(['', 'This unfinished code went along; kalfa sync pickup on the other machine goes on with it:', ...goes.map(goesLine)].join('\n'));
	const stopped = looked.filter(({ state }) => state!.code === 'stopped');
	if (stopped.length) io.out(['', 'This unfinished code could not go along:', ...stopped.map(stoppedLine)].join('\n'));
	const lines = mains.flatMap((main) => stays(io.env, main, looked));
	if (lines.length) io.out(['', 'This code stays on this machine. Commit and push it where the work is to go on elsewhere:', ...lines].join('\n'));
	else if (!stopped.length) io.out('No open Task of a Shared project here has code that is on this machine alone');
	return code;
};
