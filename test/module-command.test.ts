import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { moduleCommand } from '../src/cli/commands/module.ts';
import { moduleCatalog } from '../src/core/module-catalog.ts';
import { DEFAULT_SETTINGS } from '../src/core/settings.ts';
import { captureIo, tempDir, tempRepo } from './helpers.ts';

const packageDir = tempRepo({
	'alpha/module.yaml': 'schema: 1\ndescription: >\n  Alpha does\n  one thing.\n',
	'beta/module.yaml': 'schema: 1\ndescription: Beta does another.\n',
	'gamma/module.yaml': 'schema: 1\ndescription: Gamma.\n',
	'not-a-module/notes.md': 'no module.yaml\n',
});
const ownDir = tempRepo({ 'delta/module.yaml': 'schema: 1\ndescription: Delta lives in its own repository.\n' });
const command = moduleCommand(() => [packageDir, ownDir]);

/** A HOME whose machine settings turn on `modules`. */
function machineEnv(modules: string[]): NodeJS.ProcessEnv {
	const home = tempDir();
	mkdirSync(join(home, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(home, '.config', 'kalfa', 'config.yaml'), `schema: 1\nmodules: [${modules.join(', ')}]\n`);
	return { HOME: home };
}

async function list(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
	const io = captureIo(cwd, env);
	const code = await command.run(['list', ...args], io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

test('module list shows each Module under its folder, with what turns it on here and its description', async () => {
	const env = machineEnv(['alpha', 'beta']);
	const repo = tempRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [beta, delta]\n' });
	const { code, out, err } = await list(repo, env);
	assert.equal(code, 0);
	assert.equal(err, '');
	assert.equal(
		out,
		[
			`${packageDir} (the package)`,
			'  alpha: optional, on (machine settings)',
			'    Alpha does one thing.',
			'  beta: optional, on (machine settings, kalfa.yaml)',
			'    Beta does another.',
			'  gamma: optional, off',
			'    Gamma.',
			`${ownDir} (module-dirs)`,
			'  delta: optional, on (kalfa.yaml)',
			'    Delta lives in its own repository.',
			'',
			`The modules: of the machine settings (${join(env.HOME!, '.config', 'kalfa', 'config.yaml')}) are on in every repository.`,
			'To turn a Module on for this repository: add it to modules: in kalfa.yaml, then run kalfa build.',
		].join('\n'),
	);
});

test('module list outside a repository and in one without kalfa.yaml says how Modules turn on there', async () => {
	const env = machineEnv(['gamma']);
	const outside = await list(tempDir(), env);
	assert.match(outside.out, /gamma: optional, on \(machine settings\)/);
	assert.match(outside.out, /Not in a repository: only the machine settings turn Modules on here\.$/);
	const bare = await list(tempRepo(), env);
	assert.match(bare.out, /This repository has no kalfa\.yaml: kalfa init --module <name> turns Modules on for it\.$/);
});

test('module list --json: every Module with its folder, description and switches; absent values without a key', async () => {
	const repo = tempRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [delta]\n' });
	const { code, out } = await list(repo, machineEnv(['alpha']), '--json');
	assert.equal(code, 0);
	assert.deepEqual(JSON.parse(out), {
		schema: 2,
		modules: [
			{ name: 'alpha', folder: packageDir, description: 'Alpha does one thing.', on: ['machine'] },
			{ name: 'beta', folder: packageDir, description: 'Beta does another.', on: [] },
			{ name: 'delta', folder: ownDir, description: 'Delta lives in its own repository.', on: ['project'] },
			{ name: 'gamma', folder: packageDir, description: 'Gamma.', on: [] },
		],
		problems: [],
	});
});

test('a broken Module, a Module in two folders and a name no folder holds are problems, and the rest is still listed', async () => {
	const broken = tempRepo({
		'alpha/module.yaml': 'schema: 1\n',
		'beta/module.yaml': 'schema: 1\ndescription: Beta.\n',
		'gamma/module.yaml': 'schema: 1\ndescription: Gamma.\n',
	});
	const clash = tempRepo({ 'beta/module.yaml': 'schema: 1\ndescription: Beta again.\n' });
	const repo = tempRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [gone]\n' });
	const catalog = moduleCatalog([broken, clash], { ...DEFAULT_SETTINGS, modules: ['missing'] }, { root: repo, file: { schema: 1, modules: ['gone'], plans: [], settings: {} } });
	const [alpha, beta, gamma] = catalog.modules;
	assert.equal(alpha?.description, undefined);
	assert.match(alpha?.problem ?? '', new RegExp(`^${join(broken, 'alpha', 'module.yaml')}.*description`, 's'));
	assert.deepEqual(beta, { name: 'beta', folder: broken, on: [], problem: `Module 'beta' is in more than one Module folder (${broken}, ${clash}); keep one` });
	assert.deepEqual(gamma, { name: 'gamma', kind: 'optional', folder: broken, on: [], description: 'Gamma.' });
	assert.deepEqual(catalog.problems, ["the machine settings turn on 'missing', and no Module folder holds it", "kalfa.yaml turns on 'gone', and no Module folder holds it"]);

	const io = captureIo(repo, machineEnv(['missing']));
	await moduleCommand(() => [broken, clash]).run(['list'], io);
	assert.match(io.stdout.join('\n'), /\n {2}alpha: problem: .*module\.yaml/);
	assert.match(io.stdout.join('\n'), /\n {2}gamma: optional, off\n {4}Gamma\./);
	assert.deepEqual(io.stderr, ["kalfa: the machine settings turn on 'missing', and no Module folder holds it", "kalfa: kalfa.yaml turns on 'gone', and no Module folder holds it"]);
});

test('module list shows a core Module as always on, names a list that still has it, and refuses one outside the package', async () => {
	const own = tempRepo({ 'planner/module.yaml': 'schema: 1\nkind: core\ndescription: The work data.\n' });
	const extra = tempRepo({ 'mine/module.yaml': 'schema: 1\nkind: core\ndescription: Mine.\n' });
	const repo = tempRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	const run = async (...args: string[]) => {
		const io = captureIo(repo, machineEnv(['plans']));
		assert.equal(await moduleCommand(() => [own, extra]).run(['list', ...args], io), 0);
		return { out: io.stdout.join('\n'), err: io.stderr.join('\n') };
	};
	const { out, err } = await run();
	assert.match(out, /\n {2}planner: core, on \(always, in every repository\)\n {4}The work data\./);
	assert.match(out, /\n {2}mine: problem: .*only the Module folder of the kalfa package holds core Modules/);
	assert.equal(err, 'kalfa: modules: of the machine settings names plans, which is now planner; the core Module planner is always on, so the name can go');
	const { modules, problems } = JSON.parse((await run('--json')).out);
	assert.deepEqual([modules[1], problems], [{ name: 'planner', folder: own, description: 'The work data.', on: ['core'] }, []]);
});

test('module without a known subcommand is a usage error', async () => {
	await assert.rejects(command.run([], captureIo(tempDir())), { name: 'UsageError', message: 'give a subcommand' });
	await assert.rejects(command.run(['show'], captureIo(tempDir())), { name: 'UsageError', message: "unknown subcommand 'show'" });
});
