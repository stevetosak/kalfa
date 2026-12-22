import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { modulesCommand } from '../src/cli/commands/module.ts';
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
const command = modulesCommand(() => [packageDir, ownDir]);

/** A HOME whose machine settings turn on `modules`. */
function machineEnv(modules: string[]): NodeJS.ProcessEnv {
	const home = tempDir();
	mkdirSync(join(home, '.config', 'kalfa'), { recursive: true });
	writeFileSync(join(home, '.config', 'kalfa', 'config.yaml'), `schema: 1\nmodules: [${modules.join(', ')}]\n`);
	return { HOME: home };
}

async function list(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
	const io = captureIo(cwd, env);
	const code = await command.run([ ...args], io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

test('module list shows each Module with what turns it on here and its short summary', async () => {
	const env = machineEnv(['alpha', 'beta']);
	const repo = tempRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [beta, delta]\n' });
	const { code, out, err } = await list(repo, env);
	assert.equal(code, 0);
	assert.equal(err, '');
	assert.equal(
		out,
		[
			'Modules · 3 on, 1 off',
			'',
			'on    alpha   machine settings               Alpha does one thing',
			'on    beta    machine settings, kalfa.yaml   Beta does another',
			'on    delta   kalfa.yaml                     Delta lives in its own repository',
			'off   gamma                                  Gamma',
			'',
			'Turn one on or off for this machine: kalfa setup enable <name>, kalfa setup disable <name>',
			'Turn one on for this repository: add it to modules: in kalfa.yaml, then kalfa setup build',
		].join('\n'),
	);
});

test('module list outside a repository and in one without kalfa.yaml says how Modules turn on there', async () => {
	const env = machineEnv(['gamma']);
	const outside = await list(tempDir(), env);
	assert.match(outside.out, /^on +gamma +machine settings +Gamma$/m);
	assert.match(outside.out, /\nTurn one on or off for this machine: kalfa setup enable <name>, kalfa setup disable <name>$/);
	const bare = await list(tempRepo(), env);
	assert.match(bare.out, /\nTurn one on for this repository: kalfa setup init --module <name>, since it has no kalfa\.yaml$/);
});

test('module list --json: every Module with its folder, description and switches; absent values without a key', async () => {
	const repo = tempRepo({ 'kalfa.yaml': 'schema: 1\nmodules: [delta]\n' });
	const { code, out } = await list(repo, machineEnv(['alpha']), '--json');
	assert.equal(code, 0);
	assert.deepEqual(JSON.parse(out), {
		schema: 2,
		modules: [
			{ name: 'alpha', folder: packageDir, description: 'Alpha does one thing.', on: ['machine'], default: false },
			{ name: 'beta', folder: packageDir, description: 'Beta does another.', on: [], default: false },
			{ name: 'delta', folder: ownDir, description: 'Delta lives in its own repository.', on: ['project'], default: false },
			{ name: 'gamma', folder: packageDir, description: 'Gamma.', on: [], default: false },
		],
		unknown: [],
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
	assert.deepEqual(beta, { name: 'beta', folder: broken, on: [], isDefault: false, problem: `Module 'beta' is in more than one Module folder (${broken}, ${clash}); keep one` });
	assert.deepEqual(gamma, { name: 'gamma', kind: 'optional', folder: broken, on: [], description: 'Gamma.', summary: 'Gamma', isDefault: false, advice: undefined });
	assert.deepEqual(catalog.problems, ["the machine settings turn on 'missing', and no Module folder holds it", "kalfa.yaml turns on 'gone', and no Module folder holds it"]);

	const io = captureIo(repo, machineEnv(['missing']));
	await modulesCommand(() => [broken, clash]).run([], io);
	assert.match(io.stdout.join('\n'), /^problem +alpha +.*module\.yaml/m);
	assert.match(io.stdout.join('\n'), /^off +gamma +Gamma$/m);
	assert.deepEqual(io.stderr, ["kalfa: the machine settings turn on 'missing', and no Module folder holds it", "kalfa: kalfa.yaml turns on 'gone', and no Module folder holds it"]);
});

test('module list shows a core Module as always on, names a list that still has it, and refuses one outside the package', async () => {
	const own = tempRepo({ 'planner/module.yaml': 'schema: 1\nkind: core\ndescription: The work data.\n' });
	const extra = tempRepo({ 'mine/module.yaml': 'schema: 1\nkind: core\ndescription: Mine.\n' });
	const repo = tempRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n' });
	const run = async (...args: string[]) => {
		const io = captureIo(repo, machineEnv(['plans']));
		assert.equal(await modulesCommand(() => [own, extra]).run(args, io), 0);
		return { out: io.stdout.join('\n'), err: io.stderr.join('\n') };
	};
	const { out, err } = await run();
	assert.match(out, /^on +planner +core +The work data$/m);
	assert.match(out, /^problem +mine +.*only the Module folder of the kalfa package holds core Modules/m);
	assert.equal(err, 'kalfa: modules: of the machine settings names plans, which is now planner; the core Module planner is always on, so the name can go');
	const { modules, problems } = JSON.parse((await run('--json')).out);
	assert.deepEqual([modules[1], problems], [{ name: 'planner', folder: own, description: 'The work data.', on: ['core'], default: false }, []]);
});
