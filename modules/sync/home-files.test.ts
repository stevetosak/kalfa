// Each kind of file a Memory home holds has its parser in the sync. The kinds
// come from the snapshot of the home's format, so a new one fails here until
// the sync can check it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HOME_FORMAT } from '../../src/core/memory/home-format.ts';
import { faultsOf, kindsIn } from './home-files.ts';
import { recordText } from './sync-fixtures.ts';

test('every kind of file of the current format is known, and its text in the snapshot has no fault', () => {
	const { files } = JSON.parse(readFileSync(new URL(`../../test/fixtures/home-format/${HOME_FORMAT}.json`, import.meta.url), 'utf8')) as { files: Record<string, string> };
	const paths = Object.keys(files);
	assert.ok(paths.length > 5, paths.join());
	const unread = paths.filter((path) => !kindsIn(paths)(path));
	assert.deepEqual(unread, [], 'a file of a new kind: give home-files.ts its parser');
	for (const path of paths) {
		assert.deepEqual(faultsOf(paths, [{ path, content: Buffer.from(files[path]!) }]), [], path);
		// What is no Note of kalfa can be a card of booster, which kalfa does not judge before the homes are moved (ADR 0006).
		const broken = path.includes('/notes/') ? files[path]!.replace('"made"', '"mad"') : '---\na: [\n---\n';
		assert.equal(faultsOf(paths, [{ path, content: Buffer.from(broken) }]).length, 1, `${path} with a text that is none`);
	}
});

test('a layer is the first folder of a key that holds a record or a folder of a layer, also with a longer key and in a project named like such a folder', () => {
	const ids = {
		'personal/a.md': 'a',
		'personal/rules/r.md': 'r',
		'personal/skills/s/SKILL.md': 's',
		'projects/h/o/app/a.md': 'a',
		'projects/h/g/s/app/tasks/t.md': 't',
		'projects/h/g/s/app/checkpoints/t/one.md': 't',
		'projects/h/o/gone/archive/tasks/t2.md': 't2',
		'projects/h/o/gone/archive/checkpoints/t2/one.md': 't2',
		'projects/h/o/gone/active-days/box': 'box',
		'projects/h/o/tasks/a.md': 'a',
		'projects/local/app/rules/r2.md': 'r2',
		'requests/q.yaml': 'q',
	};
	const unread = ['personal/checkpoints/t/one.json', 'personal/skills/s/run.sh', 'notes.txt', 'projects/h/o/app/skills/s/other.md', 'projects/h/o/app/data/run/README.md'];
	const kindOf = kindsIn([...Object.keys(ids), ...unread]);
	assert.deepEqual(Object.fromEntries(Object.keys(ids).map((path) => [path, kindOf(path)?.id])), ids);
	for (const path of unread) assert.equal(kindOf(path), undefined, path);
});

test('the fault says what is wrong with the file', () => {
	const faults = (text: string) => faultsOf(['personal/a.md'], [{ path: 'personal/a.md', content: Buffer.from(text) }]);
	assert.deepEqual(faults(recordText('Fine')), []);
	assert.match(faults('no header')[0]!.why, /^a Memory record starts with/);
});
