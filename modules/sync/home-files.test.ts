// Each kind of file a Memory home holds has its parser in the sync. The kinds
// come from the snapshot of the home's format, so a new one fails here until
// the sync can check it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HOME_FORMAT } from '../../src/core/memory/home-format.ts';
import { faultOf, kindOf } from './home-files.ts';
import { recordText } from './sync-fixtures.ts';

test('every kind of file of the current format is known, and its text in the snapshot has no fault', () => {
	const { files } = JSON.parse(readFileSync(new URL(`../../test/fixtures/home-format/${HOME_FORMAT}.json`, import.meta.url), 'utf8')) as { files: Record<string, string> };
	const paths = Object.keys(files);
	assert.ok(paths.length > 5, paths.join());
	const unread = paths.filter((path) => !kindOf(path));
	assert.deepEqual(unread, [], 'a file of a new kind: give home-files.ts its parser');
	for (const path of paths) {
		assert.equal(faultOf(path, Buffer.from(files[path]!)), undefined, path);
		assert.ok(faultOf(path, Buffer.from('---\na: [\n---\n')), `${path} with a text that is none`);
	}
});

test('the layer of a file ends where its key does, also for a key of more parts and a project named like a folder of a layer', () => {
	const ids = Object.fromEntries(
		['personal/a.md', 'personal/rules/r.md', 'personal/skills/s/SKILL.md', 'projects/h/o/app/a.md', 'projects/h/g/s/app/tasks/t.md', 'projects/h/o/tasks/a.md', 'requests/q.yaml'].map((path) => [path, kindOf(path)?.id]),
	);
	assert.deepEqual(ids, { 'personal/a.md': 'a', 'personal/rules/r.md': 'r', 'personal/skills/s/SKILL.md': 's', 'projects/h/o/app/a.md': 'a', 'projects/h/g/s/app/tasks/t.md': 't', 'projects/h/o/tasks/a.md': 'a', 'requests/q.yaml': 'q' });
	for (const path of ['personal/checkpoints/t/one.json', 'personal/skills/s/run.sh', 'notes.txt', 'projects/h/o/app/skills/s/other.md']) assert.equal(kindOf(path), undefined, path);
});

test('the fault names the file and what is wrong with it', () => {
	assert.equal(faultOf('personal/a.md', Buffer.from(recordText('Fine'))), undefined);
	assert.match(faultOf('personal/a.md', Buffer.from('no header'))!, /^personal\/a\.md: /);
});
