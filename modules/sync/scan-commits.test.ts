import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commit, git, machines } from './bundle-fixtures.ts';
import { gitIn, TooMuchOutput } from './git-run.ts';
import { githubToken } from './made-up-secrets.ts';
import { scanCommits } from './scan-commits.ts';
import { scanForSecrets } from './secret-scan.ts';

test("the scan of a whole history names each place, also under the Operator's own settings for diffs", async () => {
	const { one } = machines({ '.gitattributes': '*.txt diff=hidden\n', 'base.txt': `one\n${githubToken('base')}\n` });
	for (const [key, value] of Object.entries({ 'diff.hidden.textconv': 'true', 'diff.noprefix': 'true', 'diff.mnemonicPrefix': 'true', 'color.ui': 'always', 'diff.interHunkContext': '9', 'diff.suppressBlankEmpty': 'true', 'log.showSignature': 'true', 'log.showRoot': 'false', 'diff.renames': 'copies' })) git(one, 'config', key, value);
	const spread = commit(one, { 'b/with blank ü.txt': `${'line\n'.repeat(3)}\n\nend\n` });
	const inOne = commit(one, { 'b/with blank ü.txt': `first\n${'line\n'.repeat(3)}\n\n${githubToken('late')}\n++ b/no-header ${githubToken('header')}\nend\n` });
	const found = await scanCommits(gitIn(one), { tips: ['HEAD'] }, scanForSecrets);
	const base = git(one, 'rev-parse', 'origin/main');
	assert.deepEqual(found.findings, [
		{ file: `b/with blank ü.txt in commit ${inOne.slice(0, 10)}`, path: 'b/with blank ü.txt', line: 7, rule: 'github' },
		{ file: `b/with blank ü.txt in commit ${inOne.slice(0, 10)}`, path: 'b/with blank ü.txt', line: 8, rule: 'github' },
		{ file: `base.txt in commit ${base.slice(0, 10)}`, path: 'base.txt', line: 2, rule: 'github' },
	]);
	assert.deepEqual((await scanCommits(gitIn(one), { tips: ['HEAD'], not: [inOne] }, scanForSecrets)).findings, []);
	assert.equal((await scanCommits(gitIn(one), { tips: [spread] }, scanForSecrets)).findings.length, 1);
	await assert.rejects(scanCommits(gitIn(one), { tips: ['HEAD'], max: 20 }, scanForSecrets), TooMuchOutput);
});

test('a merge: the text that no parent has is scanned, with its line in the result', async () => {
	const { one } = machines();
	commit(one, { 'a.txt': 'one\nmine\nthree\n' });
	git(one, 'switch', '-q', '-c', 'other', 'origin/main');
	commit(one, { 'a.txt': 'one\ntheirs\nthree\n' });
	git(one, 'switch', '-q', 'feat/x');
	assert.throws(() => git(one, 'merge', '-q', 'other'));
	const merge = commit(one, { 'a.txt': `one\nmine\ntheirs\n${githubToken()}\nthree\n` });
	const { findings } = await scanCommits(gitIn(one), { tips: ['HEAD'], not: ['origin/main'] }, scanForSecrets);
	assert.deepEqual(findings, [{ file: `a.txt in commit ${merge.slice(0, 10)}`, path: 'a.txt', line: 4, rule: 'github' }]);
});
