import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { claudeUser } from '../src/adapters/claude/user.ts';
import { installCommand, uninstallCommand } from '../src/cli/commands/install.ts';
import { KalfaError } from '../src/core/errors.ts';
import type { MachineStepContext } from '../src/core/machine-step.ts';
import { captureIo, tempRepo } from './helpers.ts';

const modulesDir = tempRepo({
	'guardrails/module.yaml': "schema: 1\ndescription: Hard rules.\ncommands:\n  ask: ['git clean *', 'git restore *']\n",
});
const pkg = tempRepo({ 'package.json': '{}\n', 'dist/kalfa-hook': '', 'dist/adapters/claude/status-tap': '' });
const shim = join(pkg, 'dist/kalfa-hook');
const tap = join(pkg, 'dist/adapters/claude/status-tap');
const adapters = new Map([['claude', claudeAdapter]]);
const install = installCommand(adapters, () => [modulesDir], () => pkg);
const uninstall = uninstallCommand(adapters, () => [modulesDir]);

const FOREIGN = { matcher: 'Bash', hooks: [{ type: 'command', command: 'operator-own-hook', timeout: 5 }] };
const OPERATOR = {
	model: 'opus',
	statusLine: { type: 'command', command: '~/.claude/statusline.sh --short' },
	permissions: { allow: ['Bash(ls)'], ask: ['Bash(git restore *)'] },
	hooks: { PreToolUse: [FOREIGN], Notification: [{ hooks: [{ type: 'command', command: 'notify-me' }] }] },
};

function machine(settings: unknown, modules = '[guardrails]'): string {
	const files: Record<string, string> = { '.config/kalfa/config.yaml': `schema: 1\nmodules: ${modules}\n` };
	if (settings !== undefined) files['.claude/settings.json'] = JSON.stringify(settings);
	return tempRepo(files);
}

async function run(command: typeof install, home: string, ...args: string[]) {
	const io = captureIo(home, { HOME: home });
	const code = await command.run(args, io);
	return { code, out: io.stdout.join('\n') };
}

const settings = (home: string) => JSON.parse(readFileSync(join(home, '.claude/settings.json'), 'utf8'));
const backups = (home: string) => readdirSync(join(home, '.claude')).filter((name) => name.startsWith('settings.json.bak-kalfa-'));

test('install adds a hook per Core event, wraps the status line and adds the approvals, and keeps everything else', async () => {
	const home = machine(OPERATOR);
	const first = await run(install, home);
	assert.equal(first.code, 0);
	const after = settings(home);
	assert.equal(after.model, 'opus');
	assert.deepEqual(after.hooks.PreToolUse[0], FOREIGN, 'the foreign hook stays first');
	assert.deepEqual(after.hooks.PreToolUse[1], { matcher: 'Bash', hooks: [{ type: 'command', command: `${shim} claude command.before`, timeout: 10 }] });
	assert.deepEqual(after.hooks.Notification, OPERATOR.hooks.Notification);
	for (const [hook, event] of [['SessionStart', 'session.start'], ['UserPromptSubmit', 'prompt.submit'], ['PostToolUse', 'tool.after']] as const) {
		assert.deepEqual(after.hooks[hook], [{ hooks: [{ type: 'command', command: `${shim} claude ${event}`, timeout: 10 }] }], hook);
	}
	assert.equal(after.statusLine.command, `${tap} ~/.claude/statusline.sh --short`);
	assert.deepEqual(after.permissions, { allow: ['Bash(ls)'], ask: ['Bash(git restore *)', 'Bash(git clean *)'] });
	assert.equal(backups(home).length, 1);
	assert.ok(existsSync(join(home, '.config/kalfa/install.yaml')));

	const second = await run(install, home);
	assert.match(second.out, /nothing to change/);
	assert.equal(backups(home).length, 1, 'no backup when nothing changes');
});

test("install takes over hand-written kalfa hooks without a second copy, and uninstall leaves the Operator's settings", async () => {
	const hand = { matcher: '^(startup|resume)$', hooks: [{ type: 'command', command: "'/old place/kalfa-hook' claude session.start", timeout: 10 }] };
	const before = { ...OPERATOR, hooks: { ...OPERATOR.hooks, SessionStart: [{ hooks: [{ type: 'command', command: 'herdr-state' }] }, hand] } };
	const home = machine(before);
	await run(install, home);
	const sessionStart = settings(home).hooks.SessionStart;
	assert.equal(sessionStart.length, 2);
	assert.equal(sessionStart[0].hooks[0].command, 'herdr-state');
	assert.equal(sessionStart[1].hooks[0].command, `${shim} claude session.start`);

	const removed = await run(uninstall, home);
	assert.equal(removed.code, 0);
	const left = settings(home);
	// The hand-written kalfa hook is kalfa's too, so it goes; the Operator's approval that a Module also wants stays.
	assert.deepEqual(left, { ...OPERATOR, hooks: { ...OPERATOR.hooks, SessionStart: [{ hooks: [{ type: 'command', command: 'herdr-state' }] }] } });
	assert.ok(!existsSync(join(home, '.config/kalfa/install.yaml')));
});

test('install then uninstall gives back the same settings content', async () => {
	const home = machine(OPERATOR);
	await run(install, home);
	await run(uninstall, home);
	assert.deepEqual(settings(home), OPERATOR);
});

test("install turns off the harness's own memory, and uninstall puts back the value it had", async () => {
	for (const before of [undefined, true]) {
		const operator = before === undefined ? OPERATOR : { ...OPERATOR, autoMemoryEnabled: before };
		const home = machine(operator);
		const { out } = await run(install, home);
		assert.equal(settings(home).autoMemoryEnabled, false);
		assert.match(out, /native-memory: autoMemoryEnabled = false; kalfa's Standing memory replaces it/);
		assert.equal((await run(install, home)).out.includes('native-memory'), false, 'a second install changes nothing');
		const { out: removed } = await run(uninstall, home);
		assert.match(removed, /autoMemoryEnabled put back/);
		assert.deepEqual(settings(home), operator);
	}
});

test('install sets the idle compaction size in env next to the Operator\'s variables; uninstall removes only it', async () => {
	const cases: Array<typeof OPERATOR & { env?: Record<string, string> }> = [OPERATOR, { ...OPERATOR, env: { MY_VAR: '1' } }, { ...OPERATOR, env: { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '300000' } }];
	for (const operator of cases) {
		const home = machine(operator);
		const { out } = await run(install, home);
		assert.equal(settings(home).env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS, '100000');
		assert.match(out, /idle-compact: env\.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS = "100000"; an idle session from 100k tokens is compacted/);
		assert.equal(settings(home).env.MY_VAR, operator.env?.MY_VAR);
		await run(uninstall, home);
		assert.deepEqual(settings(home), operator);
	}
});

test('an install.yaml from before the settings map still puts back the memory setting', async () => {
	const home = machine({ ...OPERATOR, autoMemoryEnabled: false });
	const state = { schema: 1, harnesses: { claude: { approvals: { allow: [], ask: [], deny: [] }, 'native-memory': { previous: true } } } };
	writeFileSync(join(home, '.config/kalfa/install.yaml'), JSON.stringify(state));
	await run(install, home);
	assert.deepEqual(JSON.parse(readFileSync(join(home, '.config/kalfa/install.yaml'), 'utf8')).harnesses.claude.settings['native-memory'], { previous: true });
	await run(uninstall, home);
	assert.equal(settings(home).autoMemoryEnabled, true);
});

test("the Operator's own memory setting stays theirs: already off, or changed after the install", async () => {
	const already = machine({ ...OPERATOR, autoMemoryEnabled: false });
	await run(install, already);
	await run(uninstall, already);
	assert.equal(settings(already).autoMemoryEnabled, false, 'kalfa did not turn it off, so it does not turn it on');

	const changed = machine(OPERATOR);
	await run(install, changed);
	const data = settings(changed);
	writeFileSync(join(changed, '.claude/settings.json'), JSON.stringify({ ...data, autoMemoryEnabled: true }));
	const { out } = await run(uninstall, changed);
	assert.match(out, /changed by hand; left as it is/);
	assert.equal(settings(changed).autoMemoryEnabled, true);
});

test('without a settings file, install writes one, and uninstall leaves it empty', async () => {
	const home = machine(undefined, '[]');
	await run(install, home);
	assert.equal(settings(home).statusLine.command, tap);
	assert.equal(backups(home).length, 0);
	await run(uninstall, home);
	assert.deepEqual(settings(home), {});
});

test('a dry run writes nothing', async () => {
	const home = machine(OPERATOR);
	const out = await run(install, home, '--dry-run');
	assert.match(out.out, /dry run: nothing was written/);
	assert.deepEqual(settings(home), OPERATOR);
	assert.ok(!existsSync(join(home, '.config/kalfa/install.yaml')));
});

test('a status line with a shell operator is refused, and nothing is written', async () => {
	const home = machine({ statusLine: { type: 'command', command: 'git branch | head -1' } });
	await assert.rejects(run(install, home), (error: Error) => error instanceof KalfaError && /shell operator/.test(error.message));
	assert.deepEqual(settings(home), { statusLine: { type: 'command', command: 'git branch | head -1' } });
});

test('the Claude user layout knows a quoted shim and a quoted tap as kalfa\'s', () => {
	const data = { hooks: { Stop: [{ hooks: [{ type: 'command', command: '"/a b/kalfa-hook" claude task.close' }] }] }, statusLine: { type: 'command', command: "'/a b/status-tap' own-line" } };
	assert.deepEqual(claudeUser.hooks(data, undefined), { statusLine: data.statusLine });
	assert.deepEqual(claudeUser.statusLine!(data, undefined), { ...data, statusLine: { type: 'command', command: 'own-line' } });
	assert.equal(claudeUser.hooks({ model: 'x' }, undefined).model, 'x');
	const same = { model: 'x' };
	assert.equal(claudeUser.hooks(same, undefined), same, 'unchanged data is the same object');
});

test("the Claude user layout names the programs of kalfa's hooks once each, quoted or not, and no other tool's", () => {
	const hook = (command: string) => ({ type: 'command', command });
	const data = {
		hooks: {
			Stop: [{ hooks: [hook('"/a b/kalfa-hook" claude task.close'), hook('/other/tool.sh')] }],
			SessionStart: [{ hooks: [hook('"/a b/kalfa-hook" claude session.start')] }, { hooks: [hook('/c/dist/kalfa-hook claude session.start')] }],
		},
	};
	assert.deepEqual(claudeUser.hookPrograms(data), ['/a b/kalfa-hook', '/c/dist/kalfa-hook']);
	assert.deepEqual(claudeUser.hookPrograms({ model: 'x' }), []);
});

test("a machine step's entries go into the agent's environment beside the Operator's; a Module switched off or uninstall puts back what was there", async () => {
	const step = {
		install: () => [],
		uninstall: () => [],
		agentEnv: (context: MachineStepContext) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_VALUE_0: join(context.env.HOME!, 'hooks') }),
	};
	const withEnv = installCommand(adapters, () => [modulesDir], () => pkg, new Map([['guardrails', step]]));
	const operator = { ...OPERATOR, env: { MY_VAR: '1', GIT_CONFIG_COUNT: '2' } };
	const home = machine(operator);

	const { out } = await run(withEnv, home);
	assert.deepEqual(settings(home).env, { MY_VAR: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_VALUE_0: join(home, 'hooks'), CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '100000' });
	assert.match(out, /agent-env:GIT_CONFIG_VALUE_0: env\.GIT_CONFIG_VALUE_0 = ".*hooks"; in the environment of the agent's commands/);
	assert.deepEqual(JSON.parse(readFileSync(join(home, '.config/kalfa/install.yaml'), 'utf8')).harnesses.claude.settings['agent-env:GIT_CONFIG_COUNT'], { previous: '2', value: '1' });
	assert.equal((await run(withEnv, home)).out.includes('agent-env'), false, 'a second install changes nothing');

	writeFileSync(join(home, '.config/kalfa/config.yaml'), 'schema: 1\nmodules: []\n');
	await run(withEnv, home);
	assert.deepEqual(settings(home).env, { MY_VAR: '1', GIT_CONFIG_COUNT: '2', CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '100000' }, 'the Module is off: its entries go, the earlier value comes back');

	writeFileSync(join(home, '.config/kalfa/config.yaml'), 'schema: 1\nmodules: [guardrails]\n');
	await run(withEnv, home);
	await run(uninstall, home);
	assert.deepEqual(settings(home), operator);
});

test('install runs the steps of the machine Modules that are on and records them; uninstall and an install with the Module off undo only those; a failed step gives exit 1', async () => {
	const calls: string[] = [];
	const step = (name: string, fail = false) => ({
		install: (context: MachineStepContext) => {
			calls.push(`install ${name} ${context.moduleDir} dry=${context.dryRun}`);
			if (fail) throw new Error('herdr is down');
			return [`${name} set`];
		},
		uninstall: (context: MachineStepContext) => {
			calls.push(`uninstall ${name} dry=${context.dryRun}`);
			return [`${name} gone`];
		},
	});
	const steps = new Map([['guardrails', step('guardrails')], ['other', step('other')]]);
	const otherDir = tempRepo({ 'other/module.yaml': 'schema: 1\ndescription: Another.\n' });
	const withSteps = installCommand(adapters, () => [modulesDir, otherDir], () => pkg, steps);
	const home = machine(undefined);

	const dry = await run(withSteps, home, '--dry-run');
	assert.equal(dry.code, 0);
	assert.match(dry.out, /guardrails Module:\n  guardrails set\ndry run: nothing was written$/);
	assert.deepEqual(calls, [`install guardrails ${join(modulesDir, 'guardrails')} dry=true`], "'other' is not a machine Module that is on");

	calls.length = 0;
	assert.equal((await run(withSteps, home)).code, 0);
	assert.match(readFileSync(join(home, '.config/kalfa/install.yaml'), 'utf8'), /"steps": \[\n\s+"guardrails"\n\s+\]/);
	const off = machine(undefined, '[]');
	writeFileSync(join(off, '.config/kalfa/install.yaml'), readFileSync(join(home, '.config/kalfa/install.yaml')));
	calls.length = 0;
	assert.match((await run(withSteps, off)).out, /guardrails Module:\n  guardrails gone/);
	assert.deepEqual(calls, ['uninstall guardrails dry=false'], 'the Module is off now, so install undoes its step');

	calls.length = 0;
	const io = captureIo(home, { HOME: home });
	assert.equal(await uninstallCommand(adapters, () => [modulesDir, otherDir], steps).run([], io), 0);
	assert.deepEqual(calls, ['uninstall guardrails dry=false'], "uninstall undoes only the recorded steps; 'other' never ran");
	assert.ok(!existsSync(join(home, '.config/kalfa/install.yaml')));

	const failing = installCommand(adapters, () => [modulesDir], () => pkg, new Map([['guardrails', step('guardrails', true)]]));
	const failIo = captureIo(home, { HOME: home });
	assert.equal(await failing.run([], failIo), 1);
	assert.match(failIo.stderr.join('\n'), /the guardrails Module's step failed: herdr is down/);
	assert.ok(existsSync(join(home, '.config/kalfa/install.yaml')), 'the settings are still written');
});

test('install adds the approvals of the core Modules with no list, and says that the gone name plans can go', async () => {
	const dir = tempRepo({ 'planner/module.yaml': "schema: 1\nkind: core\ndescription: d\ncommands:\n  allow: ['kalfa plan list*']\n" });
	const command = installCommand(adapters, () => [dir], () => pkg);
	for (const [modules, notice] of [['[]', []], ['[plans]', ['kalfa: modules: of the machine settings names plans, which is now planner; the core Module planner is always on, so the name can go']]] as const) {
		const home = machine(undefined, modules);
		const io = captureIo(home, { HOME: home });
		assert.equal(await command.run([], io), 0);
		assert.deepEqual(settings(home).permissions, { allow: ['Bash(kalfa plan list*)'] });
		assert.deepEqual(io.stderr, notice);
	}
});
