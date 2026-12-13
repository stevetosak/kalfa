import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareWorktree } from '../src/core/worktree.ts';
import { cloned, git } from './space-fixtures.ts';

test('a Task worktree: a new branch from the remote default, an existing one reused, a remote branch tracked', () => {
	const { dir, main, origin } = cloned();
	const made = prepareWorktree(main, 'feat/new');
	assert.equal(made.path, join(dir, 'proj.worktrees', 'feat-new'));
	assert.match(made.note, /new branch feat\/new from origin\/(main|master)/);
	assert.match(prepareWorktree(main, 'feat/new').note, /exists: using it/);

	git(origin, 'branch', 'feat/remote', 'HEAD');
	assert.match(prepareWorktree(main, 'feat/remote').note, /tracking origin\/feat\/remote/);
});

test("a Task worktree of a repository named by another path, as a session host's Project list can: the same one is used again", () => {
	const { dir, main } = cloned();
	symlinkSync(main, join(dir, 'other-name'));
	const named = join(dir, 'other-name');
	const made = prepareWorktree(named, 'feat/x');
	assert.equal(prepareWorktree(named, 'feat/x').path, made.path);
});

test('a Task worktree from a base: a new branch starts at it (a local ref or a branch on origin); an existing branch ignores it', async () => {
	const { main, origin } = cloned();
	git(origin, 'branch', 'release', 'HEAD');
	const made = prepareWorktree(main, 'feat/b', undefined, 'release');
	assert.match(made.note, /new branch feat\/b from origin\/release/);
	assert.match(prepareWorktree(main, 'feat/b', undefined, 'release').note, /--base release is not used, the branch exists/);
	assert.throws(() => prepareWorktree(main, 'feat/c', undefined, 'nope'), /--base nope: no branch, tag or commit/);
});
