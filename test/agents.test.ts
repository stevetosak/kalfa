import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Adapter } from '../src/adapters/adapter.ts';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { claudeRules } from '../src/adapters/claude/rules.ts';
import { agentCommand } from '../src/cli/commands/agent.ts';
import { buildCommand } from '../src/cli/commands/build.ts';
import { doctorCommand } from '../src/cli/commands/doctor.ts';
import { ruleCommand } from '../src/cli/commands/rule.ts';
import { layerFor, layerName } from '../src/cli/layers.ts';
import { readRegistry, registryPath, registryProblems, sessionAgent } from '../src/core/agents.ts';
import type { BoosterProject } from '../src/core/booster.ts';
import { type Layer, memoryHome, projectLayerOfKey } from '../src/core/memory/home.ts';
import { sessionContext } from '../src/core/memory/session-layers.ts';
import { readPack } from '../src/core/rules/pack.ts';
import { sessionRules } from '../src/core/rules/session.ts';
import { DEFAULT_SETTINGS } from '../src/core/settings.ts';
import { coreModule } from '../src/modules/core.ts';
import { captureIo, gitRepo, tempRepo } from './helpers.ts';

const adapters = new Map<string, Adapter>([['claude', claudeAdapter]]);
const pkg = tempRepo({ 'package.json': '{}\n', 'dist/kalfa-hook': '', 'dist/adapters/claude/status-tap': '' });

const REGISTRY = [
	'schema: 1',
	'agents:',
	'  infra:',
	'    store: github.com/o/infra',
	'    systems: [cluster]',
	'  work:',
	'    store: github.com/o/work',
	'    repositories: [github.com/o/app, github.com/o/work]',
	'  tools:',
	'    repositories: [github.com/o/tool]',
	'',
].join('\n');

/** A machine with its own HOME, so its own Memory home, holding `registry` (none when null). */
function machine(registry: string | null = REGISTRY) {
	const home = tempRepo({ '.config/kalfa/config.yaml': 'schema: 1\nmodules: []\n' });
	const env: NodeJS.ProcessEnv = { HOME: home };
	if (registry !== null) {
		mkdirSync(memoryHome(env), { recursive: true });
		writeFileSync(registryPath(memoryHome(env)), registry);
	}
	return env;
}

/** A kalfa repository whose origin gives it the key `github.com/o/<name>`. */
function repo(name: string) {
	const root = gitRepo({ 'kalfa.yaml': 'schema: 1\nmodules: []\n', '.gitignore': '.kalfa/\n.claude/\n' });
	execFileSync('git', ['-C', root, 'remote', 'add', 'origin', `git@github.com:o/${name}.git`]);
	return root;
}

const project = (root: string) => ({ root, file: undefined });
const labels = (layers: Layer[]) => layers.map((l) => `${l.label}${l.agent ? ` [${l.agent}]` : ''}`);

test('the registry lists each Agent with its Store first among its repositories, each once; no file is no Agent', () => {
	const agents = readRegistry(memoryHome(machine()));
	assert.deepEqual(
		agents.map((a) => [a.name, a.store, a.repositories, a.systems]),
		[
			['infra', 'github.com/o/infra', ['github.com/o/infra'], ['cluster']],
			['work', 'github.com/o/work', ['github.com/o/work', 'github.com/o/app'], []],
			['tools', undefined, ['github.com/o/tool'], []],
		],
	);
	assert.deepEqual(registryProblems(agents), []);
	assert.deepEqual(readRegistry(memoryHome(machine(null))), []);
});

test('the registry refuses a name or a key of the wrong shape, and names a repository with two owners', () => {
	assert.throws(() => readRegistry(memoryHome(machine('schema: 1\nagents:\n  Work: {}\n'))), /Agent name/);
	assert.throws(() => readRegistry(memoryHome(machine('schema: 1\nagents:\n  work:\n    repositories: [app]\n'))), /project key/);
	const twice = readRegistry(memoryHome(machine('schema: 1\nagents:\n  a:\n    repositories: [github.com/o/app]\n  b:\n    store: github.com/o/app\n')));
	assert.deepEqual(registryProblems(twice), ['github.com/o/app has 2 owners (a, b); a repository has one']);
});

test("the owner of the repository is the session's Agent, over the name the session host gives; a free folder takes the host's name", () => {
	const env = machine();
	const home = memoryHome(env);
	const owned = sessionAgent(home, { ...env, KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' }, 'github.com/o/app');
	assert.deepEqual([owned.agent?.agent.name, owned.agent?.by, owned.agent?.role], ['work', 'owner', 'worker']);
	assert.match(owned.notes.join('\n'), /named the Agent infra, but work owns this repository/);
	const free = sessionAgent(home, { ...env, KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' }, 'github.com/o/free');
	assert.deepEqual([free.agent?.agent.name, free.agent?.by, free.agent?.role, free.notes], ['infra', 'host', 'main', []]);
	assert.deepEqual(sessionAgent(home, env, 'github.com/o/free'), { notes: [] });
	const unknown = sessionAgent(home, { ...env, KALFA_AGENT: 'nobody', KALFA_AGENT_ROLE: 'boss' }, undefined);
	assert.equal(unknown.agent, undefined);
	assert.match(unknown.notes.join('\n'), /KALFA_AGENT_ROLE=boss is not a role/);
	assert.match(unknown.notes.join('\n'), /KALFA_AGENT=nobody names no Agent/);
});

test('a broken registry, or a repository with two owners, gives the session no Agent and a note, never an error', () => {
	const broken = machine('schema: 1\nagents: [work]\n');
	const result = sessionAgent(memoryHome(broken), { ...broken, KALFA_AGENT: 'work' }, 'github.com/o/app');
	assert.equal(result.agent, undefined);
	assert.match(result.notes.join('\n'), /the Agent registry is left out/);
	assert.deepEqual(labels(sessionContext(broken, project(repo('app'))).layers), ['personal', 'github.com/o/app']);
	const twice = machine('schema: 1\nagents:\n  a:\n    repositories: [github.com/o/app]\n  b:\n    store: github.com/o/app\n');
	const shared = sessionAgent(memoryHome(twice), twice, 'github.com/o/app');
	assert.equal(shared.agent, undefined);
	assert.match(shared.notes.join('\n'), /github.com\/o\/app has 2 owners in the registry \(a, b\)/);
});

test("a session sees the Personal layer, its Agent's layer and the repository's; in the Store that layer once", () => {
	const env = machine();
	const app = sessionContext(env, project(repo('app')));
	assert.deepEqual(labels(app.layers), ['personal', 'github.com/o/work [work]', 'github.com/o/app']);
	assert.equal(app.agentLayer, app.layers[1]);
	const store = sessionContext(env, project(repo('work')));
	assert.deepEqual(labels(store.layers), ['personal', 'github.com/o/work']);
	assert.equal(store.agentLayer, store.layers[1]);
	const noStore = sessionContext(env, project(repo('tool')));
	assert.deepEqual([labels(noStore.layers), noStore.agent?.agent.name, noStore.agentLayer], [['personal', 'github.com/o/tool'], 'tools', undefined]);
	assert.deepEqual(labels(sessionContext({ ...env, KALFA_AGENT: 'infra' }, undefined).layers), ['personal', 'github.com/o/infra [infra]']);
	assert.deepEqual(labels(sessionContext(env, project(repo('free'))).layers), ['personal', 'github.com/o/free']);
});

test("--layer agent names the layer of the session's Agent, and is refused where the session has none", () => {
	const env = machine();
	assert.equal(layerName('agent'), 'agent');
	assert.throws(() => layerName('team'), /--layer is personal, project or agent, not 'team'/);
	assert.deepEqual(labels([layerFor(captureIo(repo('app'), env), 'agent')]), ['github.com/o/work [work]']);
	assert.deepEqual(labels([layerFor(captureIo(repo('work'), env), 'agent')]), ['github.com/o/work']);
	assert.throws(() => layerFor(captureIo(repo('tool'), env), 'agent'), /Agent tools has no store yet/);
	assert.throws(() => layerFor(captureIo(repo('free'), env), 'agent'), /this session has no Agent/);
});

test('kalfa agent list shows each Agent and this session\'s; --json pins the registry path, the Agents and the problems', async () => {
	const env = machine();
	const io = captureIo(repo('app'), env);
	assert.equal(await agentCommand.run(['list'], io), 0);
	assert.equal(
		io.stdout.join('\n'),
		[
			'infra: store github.com/o/infra',
			'  repositories: github.com/o/infra',
			'  live systems: cluster',
			'work: store github.com/o/work',
			'  repositories: github.com/o/work, github.com/o/app',
			'tools: no store yet',
			'  repositories: github.com/o/tool',
			'\nThis session: Agent work (it owns this repository; store github.com/o/work), no role (the session host named none)',
		].join('\n'),
	);
	const json = captureIo(repo('free'), env);
	await agentCommand.run(['list', '--json'], json);
	assert.deepEqual(JSON.parse(json.stdout[0]!), {
		schema: 1,
		registry: registryPath(memoryHome(env)),
		agents: [
			{ name: 'infra', store: 'github.com/o/infra', repositories: ['github.com/o/infra'], systems: ['cluster'] },
			{ name: 'work', store: 'github.com/o/work', repositories: ['github.com/o/work', 'github.com/o/app'], systems: [] },
			{ name: 'tools', repositories: ['github.com/o/tool'], systems: [] },
		],
		problems: [],
	});
	const none = captureIo(repo('app'), machine(null));
	await agentCommand.run(['list'], none);
	assert.match(none.stdout[0]!, /^no Agents: name them in .*agents\.yaml/);
});

test("kalfa doctor names each project of booster's list that no Agent owns, and goes on without booster", async () => {
	const env = machine();
	const app = repo('app');
	const free = repo('free');
	const doctor = async (projects: () => BoosterProject[] | undefined) => {
		const io = captureIo(app, env);
		await doctorCommand(adapters, () => [], () => pkg, new Map(), projects).run([], io);
		return io.stdout.join('\n');
	};
	const out = await doctor(() => [
		{ name: 'app', dir: app },
		{ name: 'free', dir: free },
	]);
	assert.match(out, /^Agents: 3 in .*agents\.yaml: infra, work, tools$/m);
	assert.match(out, /^ {2}1 of booster's 2 projects have no owner; name one in the registry$/m);
	assert.match(out, /^ {4}no owner: free \(github.com\/o\/free\)$/m);
	assert.match(out, /^ {2}this session: Agent work \(it owns this repository/m);
	assert.match(await doctor(() => undefined), /booster is not installed: no owner check of its Project list/);
});

test("an Agent's rule goes to its Store's pack; kalfa build writes it in a repository the Agent owns, not again in the Store, and not where a host named the Agent", async () => {
	const env = machine();
	const [app, store, free] = [repo('app'), repo('work'), repo('free')];
	const io = captureIo(app, env, 'Why: the apps stay alike.');
	await ruleCommand(adapters, () => []).run(['add', '--layer', 'agent', '--summary', 'Use pnpm in every app.'], io);
	assert.deepEqual(
		readPack(projectLayerOfKey(memoryHome(env), 'github.com/o/work')).map((r) => r.id),
		['use-pnpm-in-every-app'],
	);
	assert.match(io.stdout.join('\n'), /The other repositories of Agent work get the rule as files at their own kalfa build/);
	const file = readFileSync(join(app, '.claude/rules/kalfa-agent/always.md'), 'utf8');
	assert.match(file, /^# Rules of the layer of Agent work \(github.com\/o\/work\) \(kalfa\)$/m);
	assert.match(file, /kalfa rule add\|change\|remove --layer agent/);
	assert.match(file, /^- Use pnpm in every app\.$/m);
	const caps = claudeAdapter.capabilities;
	assert.equal(sessionRules(project(app), env, 'claude', { project: claudeRules }, caps).inReport, 0, 'the files are current');

	await buildCommand(adapters, () => []).run([], captureIo(store, env));
	assert.ok(existsSync(join(store, '.claude/rules/kalfa-project/always.md')));
	assert.ok(!existsSync(join(store, '.claude/rules/kalfa-agent')), 'the Store writes its pack once');

	const hosted = { ...env, KALFA_AGENT: 'work' };
	await buildCommand(adapters, () => []).run([], captureIo(free, hosted));
	assert.ok(!existsSync(join(free, '.claude/rules/kalfa-agent')), 'no files in a folder the Agent does not own');
	const report = sessionRules(project(free), hosted, 'claude', { project: claudeRules }, caps);
	assert.match(report.context ?? '', /^Rules of the layer of Agent work \(github.com\/o\/work\) \(its Rule pack; no Agent of this folder, so no build writes them here\):\n- Use pnpm/m);
	assert.equal(report.notice, undefined, 'the report is the normal way there, not a fault');
});

test('the session start names the Agent and its role in one line, first', async () => {
	const env = { ...machine(), KALFA_AGENT_ROLE: 'main' };
	const app = repo('app');
	const result = await coreModule.handlers['session.start']!(
		{ name: 'session.start', source: 'startup', harness: 'claude', cwd: app },
		{ project: project(app), settings: DEFAULT_SETTINGS, env, capabilities: new Set() } as never,
	);
	assert.match(result?.context ?? '', /^This session: Agent work \(it owns this repository; store github.com\/o\/work\), main session\.$/m);
	assert.ok(result?.context?.startsWith('This session: Agent work'), result?.context);
	assert.match(result?.notice ?? '', /^kalfa: Agent work \(main\)/);
});
