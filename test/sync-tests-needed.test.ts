// Which changes run the slow tests of the sync (scripts/sync-tests-needed.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reachesSync, syncReach } from '../scripts/sync-tests-needed.ts';

test('a change of the sync, of what it builds on or of an unknown kind runs its slow tests; prose and the rest of kalfa do not', async () => {
	const reach = await syncReach();
	const reaching = (paths: string[]) => paths.filter((path) => reachesSync(path, reach));

	const runs = [
		'modules/sync/sync.ts',
		'modules/sync/module.yaml',
		'modules/sync/gone.ts',
		'modules/requests/two-machines.slow.test.ts',
		'modules/requests/elsewhere.ts',
		'src/core/memory/home.ts',
		'src/core/git.ts',
		'src/cli/main.ts',
		'test/homes-fixtures.ts',
		'package-lock.json',
		'.github/workflows/ci.yml',
		'src/cli/kalfa-hook.sh',
		'scripts/build.ts',
	];
	assert.deepEqual(reaching(runs), runs);
	assert.deepEqual(reaching(['docs/plan.md', 'kalfa.yaml', 'modules/herdr/board.ts', 'modules/meter/meter.test.ts', 'test/recap.test.ts']), []);
});
