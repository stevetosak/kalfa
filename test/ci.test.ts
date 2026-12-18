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

test('macOS on main is red after a failed job, and without a result when the newest run ended with no answer', () => {
	const run = (id: number, conclusion: string | null): Run => ({ id, conclusion, status: conclusion ? 'completed' : 'queued', head_sha: 'a', html_url: '' });
	const job = (name: string, conclusion: string, runner_id: number): MacosJob => ({ name, conclusion, runner_id });
	const [waits, green, noRunner, timeLimit, replaced, red] = [run(6, null), run(5, 'success'), run(4, 'failure'), run(3, 'cancelled'), run(2, 'cancelled'), run(1, 'failure')];
	const jobs: Record<number, MacosJob[]> = {
		4: [job('unit', 'success', 7), job('sync', 'cancelled', 0)],
		3: [job('unit', 'cancelled', 7)], // what GitHub says of a job that reached its timeout-minutes
		2: [],
		1: [job('unit', 'failure', 7), job('sync', 'success', 7)],
	};
	const last = (...runs: Run[]) => lastResult(runs, ({ id }) => jobs[id] ?? []);

	assert.deepEqual(last(green, red), { is: 'green', run: green, jobs: [] });
	assert.deepEqual(last(red, green), { is: 'red', run: red, jobs: ['unit'] });
	assert.deepEqual(last(timeLimit, green), { is: 'no result', run: timeLimit, jobs: ['unit'] });
	assert.deepEqual(last(noRunner, green), { is: 'no result', run: noRunner, jobs: ['sync'] });
	assert.deepEqual(last(noRunner), { is: 'no result', run: noRunner, jobs: ['sync'] });

	for (const unanswered of [noRunner, timeLimit, replaced]) {
		assert.deepEqual(last(unanswered, red, green), { is: 'red', run: red, jobs: ['unit'] }, 'an older red one goes first');
		assert.deepEqual(last(waits, unanswered, green), { is: 'green', run: green, jobs: [] }, 'a newer run covers it');
	}
	assert.deepEqual(last(green, replaced, red), { is: 'green', run: green, jobs: [] });
	assert.equal(last(waits, replaced), undefined);
	assert.equal(last(), undefined);
});
