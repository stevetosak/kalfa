// One file under more than one name: behind a symbolic link (the temp folder of
// macOS), and in another case where the file system ignores it.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { realPath, samePath } from '../src/core/same-path.ts';
import { tempDir } from './helpers.ts';

test('a path behind a symbolic link is the same path; one that is not there is compared as it is', () => {
	const dir = tempDir();
	mkdirSync(join(dir, 'real', 'repo'), { recursive: true });
	symlinkSync(join(dir, 'real'), join(dir, 'link'));
	assert.equal(samePath(join(dir, 'link', 'repo'), join(dir, 'real', 'repo')), true);
	assert.equal(realPath(join(dir, 'link', 'repo')), join(dir, 'real', 'repo'));
	assert.equal(samePath(join(dir, 'real'), join(dir, 'real', 'repo')), false);
	assert.equal(samePath(join(dir, 'gone'), join(dir, 'gone')), true);
	assert.equal(samePath(join(dir, 'gone'), join(dir, 'other')), false);
});

const ignoresCase = existsSync(join(tempDir(), '..').toUpperCase());

test('a path typed in another case is the same path', { skip: !ignoresCase && 'this file system knows case' }, () => {
	const dir = tempDir();
	mkdirSync(join(dir, 'Work', 'Repo'), { recursive: true });
	assert.equal(samePath(join(dir, 'work', 'repo'), join(dir, 'Work', 'Repo')), true);
	assert.equal(realPath(join(dir, 'work', 'repo')), join(dir, 'Work', 'Repo'), 'the case on disk');
});
