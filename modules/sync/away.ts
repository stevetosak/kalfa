// `kalfa away`: the Operator leaves this machine (ADR 0004). It syncs at once,
// with the result, and names what does not go along: the code of open Tasks
// that is on this machine alone.
import { parseCommandArgs } from '../../src/cli/command.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { projectKey } from '../../src/core/memory/home.ts';
import { unfinishedTasks, type UnfinishedTask } from '../../src/core/task-branches.ts';
import { MOVE_RECORDS, outsideLayer } from '../../src/core/task-checkouts.ts';
import { scanRecords } from '../../src/core/task-store.ts';
import { followRules, report, type Run, sendState } from './command.ts';
import { OTHER_SYNC_MS, syncHome } from './sync.ts';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function taskLine({ id, branch, commits, files, path }: UnfinishedTask): string {
	const what = [commits ? `${plural(commits, 'commit')} not pushed` : undefined, files ? `${plural(files, 'changed or new file')} in ${path}` : undefined];
	return `  Task ${id} (${branch}): ${what.filter(Boolean).join(', ')}`;
}

/** What of the repository at `main`, of a Shared project, stays on this machine. */
function stays(env: NodeJS.ProcessEnv, main: string): string[] {
	const outside = outsideLayer(env, main);
	const lines = outside ? [`  its Task Records, which are ${outside}; there: ${MOVE_RECORDS}`] : unfinishedTasks(scanRecords(main, env).records, main).map(taskLine);
	return lines.length ? [`${projectKey(main)}, in ${main}:`, ...lines] : [];
}

export const away: Run = async (args, io, { sharedCheckouts, writeRules, hostOf, ask }) => {
	parseCommandArgs(args, {});
	const result = await syncHome(io.env, { waitMs: OTHER_SYNC_MS, ask });
	if (result.outcome === 'off') throw new KalfaError('this machine does not sync, so its memory stays here: kalfa sync init shows how it starts');
	followRules(result, io, writeRules);
	await sendState(result, io, { hostOf, ask });
	const code = report(io, result);
	const lines = sharedCheckouts().flatMap((main) => stays(io.env, main));
	if (lines.length) io.out(['', 'This code stays on this machine. Commit and push it where the work is to go on elsewhere:', ...lines].join('\n'));
	else io.out('No open Task of a Shared project here has code that is on this machine alone');
	return code;
};
