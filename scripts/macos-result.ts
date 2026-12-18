// Tells how the tests on macOS (macos.yml) last ended on main, where they run
// after the merge. The CI asks this in each pull request, so a red main reaches
// the next agent also when the one that merged is gone. A run can end with no
// answer: GitHub gave it no runner, somebody cancelled it, or a job reached its
// time limit, which GitHub calls cancelled too. Then the check is red as well,
// unless a newer run covers it, as one does that took its place in the queue.
//
//   node scripts/macos-result.ts [branch]     exit 1: red, or no result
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

export interface Result {
	is: 'green' | 'red' | 'no result';
	run: Run;
	/** The jobs that failed, or that ended with no answer. */
	jobs: string[];
}

/** What these runs (newest first) say of the branch: nothing while the first one waits or goes on. */
export function lastResult(runs: readonly Run[], jobsOf: (run: Run) => readonly Job[]): Result | undefined {
	let unanswered: Result | undefined;
	for (const [age, run] of runs.entries()) {
		if (run.status !== 'completed') continue;
		if (run.conclusion === 'success') return unanswered ?? { is: 'green', run, jobs: [] };
		const jobs = jobsOf(run);
		const failed = jobs.filter(isRed).map(({ name }) => name);
		if (failed.length > 0) return { is: 'red', run, jobs: failed };
		if (age === 0) unanswered = { is: 'no result', run, jobs: jobs.filter(({ conclusion }) => conclusion !== 'success').map(({ name }) => name) };
	}
	return unanswered;
}

const WHAT_TO_DO = {
	red: ({ id }: Run) => `gh run view ${id} --log-failed. Look whether an open pull request or worker repairs main; if none does, repair it now in a pull request of its own.`,
	'no result': ({ id }: Run) => `no runner, cancelled, or stopped at the time limit. Start it again: gh run rerun ${id} --failed. A job that reaches its time limit again hangs: repair it as a red one.`,
};

if (import.meta.main) {
	const [branch = 'main'] = process.argv.slice(2);
	const actions = (path: string): unknown => JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/actions/${path}`], { encoding: 'utf8' }));
	const { workflow_runs } = actions(`workflows/macos.yml/runs?branch=${encodeURIComponent(branch)}&per_page=30`) as { workflow_runs: Run[] };
	const result = lastResult(workflow_runs, ({ id }) => (actions(`runs/${id}/jobs?per_page=100`) as { jobs: Job[] }).jobs);
	if (!result) console.log(`macOS has no result on ${branch} yet`);
	else {
		const { is, run, jobs } = result;
		console.log(`macOS on ${branch} at ${run.head_sha.slice(0, 8)}: ${is}, ${run.html_url}`);
		if (is !== 'green') {
			console.log(`::error::macOS on ${branch}: ${is} (${jobs.join(', ')}): ${WHAT_TO_DO[is](run)} This pull request is not the cause: it merges when its other checks are green.`);
			process.exitCode = 1;
		}
	}
}
