// Tells how the tests on macOS (macos.yml) last ended on main, where they run
// after the merge. The CI asks this in each pull request, so a red main reaches
// the next agent also when the one that merged is gone. A run that GitHub gave
// no runner, or that was cancelled, says nothing: the run before it counts.
//
//   node scripts/macos-result.ts [branch]     exit 1: red
import { execFileSync } from 'node:child_process';

export interface Run {
	id: number;
	head_sha: string;
	status: string;
	conclusion: string | null;
	html_url: string;
}
export interface Job {
	name: string;
	conclusion: string | null;
	/** 0 when GitHub had no runner for the job. */
	runner_id: number | null;
}

const isRed = ({ conclusion, runner_id }: Job): boolean => Boolean(runner_id) && (conclusion === 'failure' || conclusion === 'timed_out');

/** The newest of these runs (newest first) that says something, and its jobs that failed: none when it is green. */
export function lastResult(runs: readonly Run[], jobsOf: (run: Run) => readonly Job[]): { run: Run; failed: string[] } | undefined {
	for (const run of runs) {
		if (run.status !== 'completed') continue;
		if (run.conclusion === 'success') return { run, failed: [] };
		const failed = jobsOf(run).filter(isRed).map(({ name }) => name);
		if (failed.length > 0) return { run, failed };
	}
	return undefined;
}

if (import.meta.main) {
	const [branch = 'main'] = process.argv.slice(2);
	const actions = (path: string): unknown => JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/actions/${path}`], { encoding: 'utf8' }));
	const { workflow_runs } = actions(`workflows/macos.yml/runs?branch=${encodeURIComponent(branch)}&per_page=30`) as { workflow_runs: Run[] };
	const result = lastResult(workflow_runs, ({ id }) => (actions(`runs/${id}/jobs?per_page=100`) as { jobs: Job[] }).jobs);
	if (!result) console.log(`macOS has no result on ${branch} yet`);
	else {
		const { run, failed } = result;
		console.log(`macOS is ${failed.length > 0 ? 'red' : 'green'} on ${branch} at ${run.head_sha.slice(0, 8)}: ${run.html_url}`);
		if (failed.length > 0) {
			console.log(`::error::${branch} is red on macOS (${failed.join(', ')}): gh run view ${run.id} --log-failed. This pull request is not the cause: it merges when its other checks are green. Look whether an open pull request or worker repairs main; if none does, repair it now in a pull request of its own.`);
			process.exitCode = 1;
		}
	}
}
