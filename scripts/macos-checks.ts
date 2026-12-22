// Every check of kalfa on this Mac, with the system's own bash (3.2) and BSD
// tools first on PATH. GitHub's macOS runners came late or not at all, so the CI
// has Linux alone, and this runs on a Mac before a merge.
//
//   npm run check:macos     exit 1: a check failed, or did not run
//
// It leaves nothing out. The tree, with what is not committed, is copied to a
// scratch folder that has a HOME of its own, so the run cannot reach the dist/
// and the links that this machine runs kalfa from, its settings, or its git
// configuration. The folder stays after a failure, with the whole output of each
// check. It uses every core for about ten minutes.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, cpSync, existsSync, globSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onlyPages } from './pages-only.ts';

const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The counts at the end of what `node --test` prints. */
export function testCounts(output: string): Record<string, number> {
	return Object.fromEntries([...output.matchAll(/^ℹ (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)].map(([, name, count]) => [name, Number(count)]));
}

/** Why a run of tests that ended with 0 is still no pass. */
export function gapIn({ tests = 0, pass = 0 }: Record<string, number>): string | undefined {
	if (tests === 0) return 'no test ran';
	return pass === tests ? undefined : `${tests - pass} of ${tests} tests did not run`;
}

/** The newest of these Node programs, by the version in the path. */
export const newest = (programs: readonly string[]): string | undefined => programs.toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);

function refuse(reason: string): never {
	console.error(`check:macos: ${reason}`);
	process.exit(1);
}

function node22(): string {
	const versions = join(process.env['NVM_DIR'] ?? join(homedir(), '.nvm'), 'versions/node');
	const found = newest(globSync(join(versions, 'v22.*/bin/node'))) ?? ['/opt/homebrew/opt/node@22/bin/node', '/usr/local/opt/node@22/bin/node'].find((path) => existsSync(path));
	return found ?? refuse('Node 22 is not on this Mac, and the smoke has to run on it too: nvm install 22');
}

/** The files of the tree as they are now, without the pages, which no test may read. */
function copyTree(to: string): void {
	const files = execFileSync('git', ['-C', ROOT, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0');
	for (const file of new Set(files.filter((path) => path && !onlyPages([path])))) {
		if (existsSync(join(ROOT, file))) cpSync(join(ROOT, file), join(to, file), { recursive: true, verbatimSymlinks: true });
	}
}

interface Check {
	name: string;
	command: readonly [string, ...string[]];
	env?: NodeJS.ProcessEnv;
	tests?: true;
}

async function runAll(): Promise<number> {
	const smokeNode = node22();
	const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'kalfa-macos-')));
	const [tree, home, temp, logs] = ['tree', 'home', 'tmp', 'logs'].map((name) => join(scratch, name)) as [string, string, string, string];
	for (const dir of [tree, home, temp, logs]) mkdirSync(dir);
	copyTree(tree);

	const nodeDir = dirname(process.execPath);
	const user = userInfo().username;
	const env = { PATH: `${SYSTEM_PATH}:${nodeDir}`, HOME: home, USER: user, LOGNAME: user, SHELL: '/bin/zsh', TMPDIR: `${temp}/`, LANG: 'en_US.UTF-8', GIT_CONFIG_GLOBAL: '/dev/null' };
	const npm = join(nodeDir, 'npm');
	const failed: string[] = [];

	const run = async ({ name, command: [program, ...args], env: more, tests }: Check): Promise<boolean> => {
		const log = join(logs, `${name.replace(/[^\w.]+/g, '-')}.log`);
		const out = openSync(log, 'w');
		const begin = Date.now();
		const code = await new Promise<number | string>((resolve) => {
			const child = spawn(program, args, { cwd: tree, env: { ...env, ...more }, stdio: ['ignore', out, out] });
			child.once('error', (error) => resolve(error.message));
			child.once('close', (status, signal) => resolve(status ?? String(signal)));
		});
		closeSync(out);
		const output = readFileSync(log, 'utf8');
		const counts = testCounts(output);
		const fault = code === 0 ? tests && gapIn(counts) : `ended with ${code}`;
		const took = `${Math.round((Date.now() - begin) / 1000)} s`;
		const said = tests ? Object.entries(counts).map(([what, count]) => `${what} ${count}`) : [];
		console.log([fault ? 'FAILED' : 'ok    ', name, ...said, took, ...(fault ? [fault, log] : [])].join('  '));
		if (fault) {
			failed.push(name);
			console.log(output.split('\n').slice(-60).join('\n'));
		}
		return !fault;
	};
	const together = async (...checks: Check[]): Promise<boolean> => (await Promise.all(checks.map(run))).every(Boolean);
	const notRun = (...names: string[]): void => {
		for (const name of names) console.log(`NOT RUN  ${name}`);
		failed.push(...names);
	};

	const commit = execFileSync('git', ['-C', ROOT, 'describe', '--always', '--abbrev=12', '--exclude=*', '--dirty= with changes that are not committed'], { encoding: 'utf8' }).trim();
	const system = execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
	console.log(`kalfa ${commit}, macOS ${system}, Node ${process.version}, in ${scratch}`);

	const cache = execFileSync(npm, ['config', 'get', 'cache'], { encoding: 'utf8' }).trim();
	if (await run({ name: 'npm ci', command: [npm, 'ci', '--prefer-offline', '--no-audit', '--no-fund'], env: { npm_config_cache: cache } })) {
		await together({ name: 'typecheck', command: [npm, 'run', 'typecheck'] }, { name: 'npm test', command: [npm, 'test'], tests: true });
		// Alone, and few files at once (package.json): these tests hold time limits.
		await run({ name: 'test:sync', command: [npm, 'run', 'test:sync'], tests: true });
		const built = { smoke: 'smoke on Node 24', smoke22: 'smoke on Node 22', story: 'test:built', app: "smoke in a session host's environment" };
		if (await run({ name: 'build', command: [npm, 'run', 'build'] })) {
			await together(
				{ name: built.smoke, command: [npm, 'run', 'smoke'] },
				{ name: built.smoke22, command: [smokeNode, 'dist/kalfa.mjs', 'setup', 'doctor', '--smoke'], env: { PATH: `${SYSTEM_PATH}:${dirname(smokeNode)}` } },
				{ name: built.story, command: [npm, 'run', 'test:built'], tests: true },
				{ name: built.app, command: ['/bin/bash', 'scripts/smoke-from-an-app.sh', process.execPath] },
			);
		} else notRun(...Object.values(built));
	} else notRun('every other check');

	if (failed.length > 0) {
		console.log(`check:macos: FAILED (${failed.join(', ')}). What each check printed: ${logs}`);
		return 1;
	}
	rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	console.log(`check:macos: every check passed on ${commit}`);
	return 0;
}

if (import.meta.main) {
	if (process.platform !== 'darwin') refuse('this runs on a Mac');
	if (!process.version.startsWith('v24.')) refuse(`the tests and the build run on Node 24, and this is ${process.version}: nvm use 24`);
	process.exitCode = await runAll();
}
