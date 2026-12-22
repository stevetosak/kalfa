// What the CI may leave out, and that its required check sees every test group.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { faults, type Job } from '../scripts/ci-verdict.ts';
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
	assert.deepEqual([...(jobs['test']?.needs ?? []), 'test', 'leak-scan'].sort(), Object.keys(jobs).sort());
});
