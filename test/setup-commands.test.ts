import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { doctorCommand } from '../src/cli/commands/doctor.ts';
import { initCommand } from '../src/cli/commands/init.ts';
import { linkCommand, unlinkCommand } from '../src/cli/commands/link.ts';
import { fakeAdapter } from './fakes.ts';
import { captureIo, factLines, gitRepo, tempDir, tempRepo } from './helpers.ts';

const modulesDir = tempRepo({
	'guardrails/module.yaml': 'schema: 1\ndescription: d\nneeds:\n  - capability: command-block\n    without: the push gate only warns\n',
	'guardrails/rules/r.md': 'Rule.\n',
});
const adapters = new Map([['claude', claudeAdapter]]);
const init = initCommand(adapters, () => [modulesDir]);
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

async function run(command: { run: (args: string[], io: ReturnType<typeof captureIo>) => Promise<number> }, cwd: string, args: string[] = [], env?: NodeJS.ProcessEnv) {
	const io = captureIo(cwd, env);
	const code = await command.run(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

test('init writes kalfa.yaml, ignores .kalfa/, finds the Plans and imports AGENTS.md into CLAUDE.md', async () => {
	const root = gitRepo({
		'.gitignore': 'node_modules/',
		'AGENTS.md': '# Agents\n',
		'CLAUDE.md': 'Claude-only line.\n',
		'docs/plan.md': '---\ntype: plan\ntitle: P\nstatus: active\n---\n- [ ] step\n',
	});
	const out = await run(init, root, ['--module', 'guardrails']);
	assert.equal(out.code, 0);
	assert.equal(read(root, 'kalfa.yaml'), "schema: 1\nmodules:\n  - guardrails\nplans:\n  - docs/**/*.md\n");
	assert.equal(read(root, '.gitignore'), 'node_modules/\n.kalfa/\n');
	assert.equal(read(root, 'CLAUDE.md'), '@AGENTS.md\n\nClaude-only line.\n');
	assert.match(out.out, /next: kalfa setup build$/);

	await assert.rejects(run(init, root), /kalfa\.yaml exists already/);
});

test('init leaves an existing import and ignore alone, and only hints when there is no AGENTS.md', async () => {
	const imported = gitRepo({ '.gitignore': '.kalfa/\n', 'AGENTS.md': 'a\n', 'CLAUDE.md': '@AGENTS.md\nmore\n' });
	await run(init, imported);
	assert.equal(read(imported, '.gitignore'), '.kalfa/\n');
	assert.equal(read(imported, 'CLAUDE.md'), '@AGENTS.md\nmore\n');
	assert.equal(read(imported, 'kalfa.yaml'), 'schema: 1\nmodules: []\nplans: []\n');

	const claudeOnly = gitRepo({ 'CLAUDE.md': 'all instructions\n' });
	const out = await run(init, claudeOnly);
	assert.match(out.out, /note: CLAUDE\.md holds this repository's instructions; move the part every harness needs to AGENTS\.md/);
	assert.equal(read(claudeOnly, 'CLAUDE.md'), 'all instructions\n');
});

test('init --dry-run writes nothing, and an unknown Module is refused', async () => {
	const root = gitRepo({ 'AGENTS.md': 'a\n', 'CLAUDE.md': 'c\n' });
	const out = await run(init, root, ['--dry-run']);
	assert.match(out.out, /write kalfa\.yaml \(commit it\):\n {2}schema: 1\n {2}modules: \[\]\n {2}plans: \[\]\nadd \.kalfa\/ to \.gitignore[\s\S]*import AGENTS\.md at the top of CLAUDE\.md[\s\S]*dry run: nothing was written$/);
	assert.equal(existsSync(join(root, 'kalfa.yaml')), false);
	assert.equal(existsSync(join(root, '.gitignore')), false);
	await assert.rejects(run(init, root, ['--module', 'nope']), /unknown Module 'nope'/);
});

test('init names the Modules the machine settings turn on, the ones the project can turn on, and a chosen one already on', async () => {
	const folder = tempRepo({
		'guardrails/module.yaml': 'schema: 1\ndescription: d\n',
		'infra/module.yaml': 'schema: 1\ndescription: d\n',
		'meter/module.yaml': 'schema: 1\ndescription: d\n',
		'docs/module.yaml': 'schema: 1\ndescription: d\n',
	});
	const home = tempDir();
	mkdirSync(join(home, '.config/kalfa'), { recursive: true });
	writeFileSync(join(home, '.config/kalfa/config.yaml'), 'schema: 1\nmodules: [guardrails, meter]\n');
	const out = await run(initCommand(adapters, () => [folder]), gitRepo(), ['--module', 'infra', '--module', 'meter', '--dry-run'], { HOME: home });
	assert.match(
		out.out,
		/\nModules\nOn in every repository of this machine: guardrails, meter\nnote: meter is on already on this machine; name it in kalfa\.yaml only to turn it on for everyone who works here\nYou can turn on here: docs \(kalfa setup modules says what each does\)\n\ndry run: nothing was written$/,
	);

	const bare = await run(init, gitRepo(), ['--dry-run']);
	assert.match(bare.out, /\nOn in every repository of this machine: none\nYou can turn on here: guardrails \(kalfa setup modules says what each does\)\n/);
});

test('init offers no core Module and refuses one by name, also by a name of it that is gone', async () => {
	const folder = tempRepo({ 'planner/module.yaml': 'schema: 1\nkind: core\ndescription: d\n', 'docs/module.yaml': 'schema: 1\ndescription: d\n' });
	const command = initCommand(adapters, () => [folder]);
	const root = gitRepo();
	assert.match((await run(command, root, ['--dry-run'])).out, /\nYou can turn on here: docs \(/);
	await assert.rejects(run(command, root, ['--module', 'plans']), /^KalfaError: --module names plans, which is now planner; the core Module planner is always on, so the name can go$/);
	await assert.rejects(run(command, root, ['--module', 'planner']), /the core Module planner is always on/);
	assert.equal(existsSync(join(root, 'kalfa.yaml')), false);
});

function checkout(): string {
	const root = tempRepo({ 'package.json': '{}', 'dist/kalfa.mjs': '', 'dist/kalfa-hook': '', 'dist/adapters/claude/status-tap': '' });
	return root;
}

test('link points the bin folder at this checkout, unlink removes only those links', async () => {
	const pkg = checkout();
	const bin = join(tempDir(), 'bin');
	const env = { KALFA_BIN_DIR: bin, PATH: `/nowhere:${bin}` };
	const linked = await run(linkCommand(() => pkg), tempDir(), [], env);
	assert.match(linked.out, new RegExp(`link ${bin}/kalfa → ${pkg}/dist/kalfa\\.mjs\\nlink ${bin}/kalfa-hook → ${pkg}/dist/kalfa-hook`));
	assert.equal((await run(linkCommand(() => pkg), tempDir(), [], env)).out, `kalfa runs from ${pkg}`, 'a second link changes nothing');
	assert.match((await run(linkCommand(() => pkg), tempDir(), [], { ...env, PATH: '/nowhere' })).out, new RegExp(`\\n${bin} is not on PATH, so a shell does not find kalfa\\. .*~/\\.zprofile.*\\n  export PATH="${bin}:\\$PATH"$`));

	const other = checkout();
	await assert.rejects(run(linkCommand(() => other), tempDir(), [], env), /links to .*; run kalfa setup unlink from that checkout first/);
	const refused = await run(unlinkCommand(() => other), tempDir(), [], env);
	assert.match(refused.err, /not to this checkout; left in place/);

	assert.match((await run(unlinkCommand(() => pkg), tempDir(), [], env)).out, /remove .*kalfa\nremove .*kalfa-hook/);
	assert.equal(existsSync(join(bin, 'kalfa')), false);
});

test('link refuses a plain file in the bin folder and a checkout that is not built', async () => {
	const bin = tempDir();
	writeFileSync(join(bin, 'kalfa'), 'installed\n');
	await assert.rejects(run(linkCommand(() => checkout()), tempDir(), [], { KALFA_BIN_DIR: bin }), /exists and is not a link/);
	await assert.rejects(run(linkCommand(() => tempRepo({ 'package.json': '{}' })), tempDir(), [], { KALFA_BIN_DIR: tempDir() }), /run npm run build/);
});

test('doctor shows the install mode, the Capabilities that are off and whether the build is up to date', async () => {
	const pkg = checkout();
	const bin = tempDir();
	symlinkSync(join(pkg, 'dist/kalfa.mjs'), join(bin, 'kalfa'));
	const limited = { ...fakeAdapter, name: 'limited', capabilities: new Set(['context-injection'] as const) };
	const doctor = doctorCommand(new Map([['claude', claudeAdapter], ['limited', limited]]), () => [modulesDir], () => pkg);
	const root = gitRepo({ '.gitignore': '.kalfa/\n.claude/\n', 'kalfa.yaml': 'schema: 1\nmodules: [guardrails]\n' });
	const env = { HOME: tempDir(), PATH: `/nowhere:${bin}` };

	const before = factLines((await run(doctor, root, [], env)).out);
	assert.match(before, new RegExp(`install: linked to this checkout \\(${bin}/kalfa\\)`));
	assert.match(before, /user settings: claude: \d+ change\(s\) waiting; run kalfa setup install\n {4}hooks: write kalfa-hook for every Core event\n[\s\S]* {4}idle-compact: env\.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS = "100000"/);
	assert.match(
		before,
		/Capabilities: claude: all on\n {2}limited: 4 off\n {4}core without instruction-file: .*\n {4}core without path-rules: a path-scoped rule loads in every session.*\n {4}core without skills: a skill-form rule loads as a pointer line.*\n {4}guardrails without command-block: the push gate only warns/,
	);
	assert.match(before, /build: 1 change\(s\) waiting; run kalfa setup build\n[\s\S]*write \.claude\/rules\/kalfa-guardrails-r\.md/);
	assert.equal(existsSync(join(root, '.claude')), false, 'doctor writes nothing');

	mkdirSync(join(root, '.claude/rules'), { recursive: true });
	writeFileSync(join(root, '.claude/rules/kalfa-guardrails-r.md'), 'mine\n');
	assert.match(factLines((await run(doctor, root, [], env)).out), /build: problem: kalfa setup build changed nothing:\n {2}- \.claude\/rules\/kalfa-guardrails-r\.md: exists and kalfa did not write it/);
});

test('doctor counts the core Modules in, and says which names in the lists can go', async () => {
	const folder = tempRepo({ 'planner/module.yaml': 'schema: 1\nkind: core\ndescription: d\nneeds:\n  - capability: task-list\n    without: the record only\n' });
	const limited = { ...fakeAdapter, name: 'limited', capabilities: new Set(['context-injection'] as const) };
	const doctor = doctorCommand(new Map([['limited', limited]]), () => [folder], () => checkout());
	const root = gitRepo({ '.gitignore': '.kalfa/\n', 'kalfa.yaml': 'schema: 1\nmodules: [plans]\n' });
	const out = factLines((await run(doctor, root, [], { HOME: tempDir() })).out);
	assert.match(out, /\nModule names: modules: of kalfa\.yaml names plans, which is now planner; the core Module planner is always on, so the name can go\n/);
	assert.match(out, /\n {4}planner without task-list: the record only\n/);
	writeFileSync(join(root, 'kalfa.yaml'), 'schema: 1\nmodules: []\n');
	const without = factLines((await run(doctor, root, [], { HOME: tempDir() })).out);
	assert.doesNotMatch(without, /Module names:/);
	assert.match(without, /planner without task-list/);
});

test("doctor shows what the machine Modules' steps would still change, and their entries for the agent's environment", async () => {
	const home = tempRepo({ '.config/kalfa/config.yaml': 'schema: 1\nmodules: [guardrails]\n' });
	const step = {
		install: (context: { dryRun: boolean }) => [`hooks folder missing (dry run ${context.dryRun})`],
		uninstall: () => [],
		agentEnv: () => ({ GIT_CONFIG_COUNT: '1' }),
	};
	const doctor = doctorCommand(adapters, () => [modulesDir], () => checkout(), new Map([['guardrails', step]]));
	const out = factLines((await run(doctor, tempDir(), [], { HOME: home })).out);
	assert.match(out, /machine steps: guardrails: hooks folder missing \(dry run true\)\n/);
	assert.match(out, / {4}agent-env:GIT_CONFIG_COUNT: env\.GIT_CONFIG_COUNT = "1"; in the environment of the agent's commands/);
	assert.equal(existsSync(join(home, '.claude')), false, 'doctor writes nothing');

	const broken = { ...step, install: () => { throw new Error('git is gone'); } };
	const failing = doctorCommand(adapters, () => [modulesDir], () => checkout(), new Map([['guardrails', broken]]));
	assert.match(factLines((await run(failing, tempDir(), [], { HOME: home })).out), /machine steps: guardrails: problem: git is gone/);
	assert.match(factLines((await run(doctorCommand(adapters, () => [modulesDir], () => checkout()), tempDir(), [], { HOME: home })).out), /machine steps: none/);
});

test('doctor names the skill references that no installed skill answers', async () => {
	const home = tempRepo({ '.claude/skills/present/SKILL.md': 'x' });
	const root = gitRepo({ 'AGENTS.md': 'Use the `present` skill.\n', 'CLAUDE.md': '@AGENTS.md\n\nRun `/compact`, then `/gone`.\n' });
	const doctor = doctorCommand(adapters, () => [modulesDir], () => checkout());
	assert.match(factLines((await run(doctor, root, [], { HOME: home })).out), /skill references: claude: 1 of 3 not found\n {4}CLAUDE\.md:3: gone\n {4}\(not a skill\? add it to skill-refs/);
});

test('doctor leaves out the skill references that kalfa.yaml ignores, and counts them', async () => {
	const home = tempRepo({});
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\nskill-refs:\n  ignore: [callback]\n', 'CLAUDE.md': 'The redirect goes to `/callback`.\n' });
	const doctor = doctorCommand(adapters, () => [modulesDir], () => checkout());
	assert.match(factLines((await run(doctor, root, [], { HOME: home })).out), /skill references: claude: 0 found \(1 ignored\)$/m);
});

test('doctor lists the Module folders and flags a missing one and a Module in two', async () => {
	const clash = tempRepo({ 'guardrails/module.yaml': 'schema: 1\ndescription: d\n' });
	const missing = join(tempDir(), 'gone');
	const doctor = doctorCommand(adapters, () => [modulesDir, clash, missing], () => checkout());
	const out = factLines((await run(doctor, tempDir(), [], { HOME: tempDir() })).out);
	assert.match(out, new RegExp(`Module folders: 3 \\(kalfa setup modules says what each Module does\\)\n {2}${modulesDir} \\(the package\\): guardrails\n {2}${clash} \\(module-dirs\\): guardrails\n {2}${missing} \\(module-dirs\\): problem: not found\n {2}problem: Module 'guardrails' is in more than one folder`));
});

test('doctor names the Modules that the machine settings turn on', async () => {
	const doctor = doctorCommand(adapters, () => [modulesDir], () => checkout());
	const home = tempDir();
	assert.match(factLines((await run(doctor, tempDir(), [], { HOME: home })).out), /machine settings: .*config\.yaml \(not found, defaults\); Modules: none; on by default: agents, memory, sync\n/);
	mkdirSync(join(home, '.config/kalfa'), { recursive: true });
	writeFileSync(join(home, '.config/kalfa/config.yaml'), 'schema: 1\nmodules: [guardrails, meter]\n');
	assert.match(factLines((await run(doctor, tempDir(), [], { HOME: home })).out), /machine settings: .*config\.yaml; Modules: guardrails, meter; on by default: agents, memory, sync\n/);
});
