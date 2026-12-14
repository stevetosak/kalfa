// Says whether a change can reach the slow tests of the memory sync
// (*.slow.test.ts and the story in test/built): `true` or `false` on stdout,
// the reason on stderr. They run when the sync changes, or anything that it or
// these tests import, and also when a file is of a kind that this cannot judge.
// main runs them always, which finds what a file beyond the joints below broke.
//
//   node scripts/sync-tests-needed.ts <base>     e.g. origin/main
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { build } from 'esbuild';

const SYNC = 'modules/sync/';
const ROOTS = [`${SYNC}**/*.ts`, '{test,modules}/**/*.slow.test.ts', 'test/built/*.ts'];
/** Where every command and every Module comes together: what lies behind them is all of kalfa. */
const JOINTS = ['src/cli/main.ts', 'src/cli/bin.ts', 'src/modules/index.ts'];

/** The files of this repository that the sync and its slow tests import, themselves and the joints included. */
export async function syncReach(): Promise<Set<string>> {
	const { metafile } = await build({
		entryPoints: globSync(ROOTS),
		external: JOINTS.map((path) => `./${path}`),
		packages: 'external',
		bundle: true,
		write: false,
		metafile: true,
		platform: 'node',
		format: 'esm',
		outdir: 'dist',
		logLevel: 'error',
	});
	return new Set([...Object.keys(metafile.inputs), ...JOINTS]);
}

/** Files that surely cannot break a slow test, when they are not in the reach: prose, the list of Plans in kalfa.yaml, and the TypeScript of kalfa and its tests. */
const JUDGED = /\.md$|^kalfa\.yaml$|^(?:src|modules|test)\/.*\.ts$/;

/** Whether a change of this file can break a slow test. */
export const reachesSync = (path: string, reach: ReadonlySet<string>): boolean => path.startsWith(SYNC) || reach.has(path) || !JUDGED.test(path);

/** What differs from where this branch left `base`, committed or not; a file that moved counts at both places. */
function changedSince(base: string): string[] {
	const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
	return [...git('diff', '--name-only', '--no-renames', '-z', '--merge-base', base), ...git('ls-files', '-z', '--others', '--exclude-standard')];
}

if (import.meta.main) {
	const [base] = process.argv.slice(2);
	if (!base) {
		console.error('usage: node scripts/sync-tests-needed.ts <base>');
		process.exit(2);
	}
	const changed = changedSince(base);
	const reach = await syncReach();
	const reaching = changed.filter((path) => reachesSync(path, reach));
	console.error(
		reaching.length > 0
			? `the slow sync tests run: ${reaching.length} of ${changed.length} changed files can reach the sync, such as ${reaching.slice(0, 5).join(', ')}`
			: `the slow sync tests are left out: none of the ${changed.length} changed files can reach the sync`,
	);
	console.log(reaching.length > 0);
}
