// What the CI may leave out, and that its required check sees every test group.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { faults, type Job } from '../scripts/ci-verdict.ts';
import { type Job as MacosJob, lastResult, type Run } from '../scripts/macos-result.ts';
import { onlyPages } from '../scripts/pages-only.ts';

test('a change of pages alone is told from any other', () => {
	assert.ok(onlyPages(['docs/plan.md', 'docs/adr/0001-kalfa-shape.md', 'CONTEXT.md']));
	const others = ['modules/plans/skills/defer/SKILL.md', 'modules/infra/rules/kubernetes.md', 'kalfa.yaml', 'docs/example.ts', 'src/docs/x.md', 'README.md', '.github/workflows/ci.yml', 'docs/a\nb.md'];
	for (const other of others) assert.ok(!onlyPages(['docs/plan.md', other]), other);
	assert.ok(!onlyPages([]), 'no changed file is no answer');
});

test('the required check passes only when each group passed or was left out by "changes"', () => {
	const needs = (changes: Job, unit: string, sync: string): Record<string, Job> => ({ changes, unit: { result: unit }, sync: { result: sync } });
	const decided = (pages: string, sync: string): Job => ({ result: 'success', outputs: { 'pages-only': pages, sync } });
	const failed: Job = { result: 'failure', outputs: { 'pages-only': 'true' } };
	const onMain: Job = { result: 'skipped', outputs: {} };

	const passes = [
		needs(decided('true', ''), 'skipped', 'skipped'),
		needs(decided('false', 'false'), 'success', 'skipped'),
		needs(decided('false', 'true'), 'success', 'success'),
		needs(failed, 'success', 'success'),
		needs(onMain, 'success', 'success'),
	];
	for (const good of passes) assert.deepEqual(faults(good), []);

	const refused: [Record<string, Job>, RegExp][] = [
		[needs(decided('false', 'true'), 'failure', 'success'), /^unit: failure$/],
		[needs(decided('false', 'true'), 'success', 'cancelled'), /^sync: cancelled$/],
		[needs(decided('true', ''), 'failure', 'skipped'), /^unit: failure$/],
		[needs(decided('false', 'true'), 'success', 'skipped'), /^sync: skipped/],
		[needs(decided('false', 'false'), 'skipped', 'skipped'), /^unit: skipped/],
		[needs(failed, 'success', 'skipped'), /^sync: skipped/],
		[needs(onMain, 'success', 'skipped'), /^sync: skipped/],
		[{ changes: decided('true', '') }, /^no test group/],
	];
	for (const [bad, why] of refused) assert.match(faults(bad).join('\n'), why);
});

test('the required check always runs, and reads every test group of the workflow', () => {
	const { jobs } = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')) as { jobs: Record<string, { if?: string; needs?: string[] }> };
	assert.equal(jobs['test']?.if, 'always()');
	assert.deepEqual([...(jobs['test']?.needs ?? []), 'test', 'leak-scan', 'macos-on-main'].sort(), Object.keys(jobs).sort());
});

test('main is red on macOS when a job failed on a runner; a run without a runner or a cancelled one leaves the result of the run before it', () => {
	const run = (id: number, conclusion: string | null): Run => ({ id, conclusion, status: conclusion ? 'completed' : 'in_progress', head_sha: 'a', html_url: '' });
	const job = (conclusion: string, runner_id: number): MacosJob => ({ name: 'unit', conclusion, runner_id });
	const [going, green, noRunner, stopped, red] = [run(5, null), run(4, 'success'), run(3, 'failure'), run(2, 'cancelled'), run(1, 'failure')];
	const jobs: Record<number, MacosJob[]> = { 3: [job('success', 7), job('cancelled', 0)], 2: [job('cancelled', 7)], 1: [job('failure', 7)] };
	const last = (...runs: Run[]) => lastResult(runs, ({ id }) => jobs[id] ?? []);

	assert.deepEqual(last(going, noRunner, stopped, red, green), { run: red, failed: ['unit'] });
	assert.deepEqual(last(noRunner, green, red), { run: green, failed: [] });
	assert.equal(last(going, noRunner, stopped), undefined);
});
