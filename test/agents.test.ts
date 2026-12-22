import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { Adapter } from '../src/adapters/adapter.ts';
import { claudeAdapter } from '../src/adapters/claude/adapter.ts';
import { claudeRules } from '../src/adapters/claude/rules.ts';
import { listAgents } from '../src/cli/commands/agent.ts';
import { buildCommand } from '../src/cli/commands/build.ts';
import { doctorCommand } from '../src/cli/commands/doctor.ts';
import { ruleCommand } from '../src/cli/commands/rule.ts';
import { layerFor, layerName } from '../src/cli/layers.ts';
import { ownersOf, readRegistry, registryPath, registryProblems, sessionAgent, unowned } from '../src/core/agents.ts';
import type { BoosterProject } from '../src/core/booster.ts';
import { readBuildState, writeBuildState } from '../src/core/build.ts';
import { type Layer, projectLayerOfKey } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { sessionContext } from '../src/core/memory/session-layers.ts';
import { readPack } from '../src/core/rules/pack.ts';
import { sessionRules } from '../src/core/rules/session.ts';
import { DEFAULT_SETTINGS } from '../src/core/settings.ts';
import { coreModule } from '../src/modules/core.ts';
import { captureIo, factLines, gitRepo, tempRepo } from './helpers.ts';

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
	'  tools: {}',
	'',
].join('\n');

const TWO_OWNERS = 'schema: 1\nagents:\n  a:\n    store: github.com/o/app\n  b:\n    store: github.com/o/app\n';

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

test('the registry lists each Agent with its Store, the one repository it owns; an Agent with no Store owns none; no file is no Agent', () => {
	const home = memoryHome(machine());
	const agents = readRegistry(home);
	assert.deepEqual(agents, [
		{ name: 'infra', home, store: 'github.com/o/infra', systems: ['cluster'] },
		{ name: 'work', home, store: 'github.com/o/work', systems: [] },
		{ name: 'tools', home, store: undefined, systems: [] },
	]);
	assert.deepEqual(registryProblems(agents), []);
	assert.deepEqual(ownersOf(agents, 'github.com/o/work').map((a) => a.name), ['work']);
	assert.deepEqual(unowned(agents, ['github.com/o/work', 'github.com/o/tools', 'github.com/o/tools']), ['github.com/o/tools']);
	assert.deepEqual(readRegistry(memoryHome(machine(null))), []);
});

test('the registry refuses a name or a key of the wrong shape, and names a repository with two owners', () => {
	assert.throws(() => readRegistry(memoryHome(machine('schema: 1\nagents:\n  Work: {}\n'))), /Agent name/);
	assert.throws(() => readRegistry(memoryHome(machine('schema: 1\nagents:\n  work:\n    store: app\n'))), /project key/);
	const twice = readRegistry(memoryHome(machine(TWO_OWNERS)));
	assert.deepEqual(registryProblems(twice), ['github.com/o/app has 2 owners (a, b); a repository has one']);
});

test("a registry that still has 'repositories' is refused, with the Agent and what to do, also when the list is empty or names the Store only", () => {
	for (const list of ['[github.com/o/app]', '[github.com/o/work]', '[]']) {
		const env = machine(`schema: 1\nagents:\n  infra:\n    store: github.com/o/infra\n  work:\n    store: github.com/o/work\n    repositories: ${list}\n`);
		assert.throws(
			() => readRegistry(memoryHome(env)),
			(error: Error) => {
				assert.match(error.message, /Agent work has the key 'repositories', but an Agent has one repository, its store: take the key out, and give each other repository it names an Agent of its own with that repository as its store/);
				assert.doesNotMatch(error.message, /Agent infra|Unrecognized key/);
				return true;
			},
		);
	}
	const other = machine('schema: 1\nagents:\n  work:\n    repos: [github.com/o/app]\n');
	assert.throws(() => readRegistry(memoryHome(other)), /Unrecognized key: "repos"/, 'another key keeps the general message');
});

test("the owner of the repository is the session's Agent, over the name the session host gives; a free folder takes the host's name", () => {
	const env = machine();
	const home = memoryHome(env);
	const owned = sessionAgent([home], { ...env, KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'worker' }, 'github.com/o/work');
	assert.deepEqual([owned.agent?.agent.name, owned.agent?.by, owned.agent?.role], ['work', 'owner', 'worker']);
	assert.match(owned.notes.join('\n'), /named the Agent infra, but work owns this repository/);
	const free = sessionAgent([home], { ...env, KALFA_AGENT: 'infra', KALFA_AGENT_ROLE: 'main' }, 'github.com/o/free');
	assert.deepEqual([free.agent?.agent.name, free.agent?.by, free.agent?.role, free.notes], ['infra', 'host', 'main', []]);
	assert.deepEqual(sessionAgent([home], env, 'github.com/o/free'), { notes: [] });
	const unknown = sessionAgent([home], { ...env, KALFA_AGENT: 'nobody', KALFA_AGENT_ROLE: 'boss' }, undefined);
	assert.equal(unknown.agent, undefined);
	assert.match(unknown.notes.join('\n'), /KALFA_AGENT_ROLE=boss is not a role/);
	assert.match(unknown.notes.join('\n'), /KALFA_AGENT=nobody names no Agent/);
});

test('a broken registry, or a repository with two owners, gives the session no Agent and a note, never an error', () => {
	const broken = machine('schema: 1\nagents: [work]\n');
	const result = sessionAgent([memoryHome(broken)], { ...broken, KALFA_AGENT: 'work' }, 'github.com/o/app');
	assert.equal(result.agent, undefined);
	assert.match(result.notes.join('\n'), /the Agent registry is left out/);
	assert.deepEqual(labels(sessionContext(broken, project(repo('app'))).layers), ['personal', 'github.com/o/app']);
	const twice = machine(TWO_OWNERS);
	const shared = sessionAgent([memoryHome(twice)], twice, 'github.com/o/app');
	assert.equal(shared.agent, undefined);
	assert.match(shared.notes.join('\n'), /github.com\/o\/app has 2 owners in the registry \(a, b\)/);
});

test("a session sees the Personal layer and the repository's, which in the Store is its Agent's; in a folder no Agent owns the layer of the Agent its host names stands between", () => {
	const env = machine();
	const store = sessionContext(env, project(repo('work')));
	assert.deepEqual(labels(store.layers), ['personal', 'github.com/o/work']);
	assert.equal(store.hostedLayer, undefined, 'the one layer there is the repository\'s');
	const hosted = sessionContext({ ...env, KALFA_AGENT: 'work' }, project(repo('free')));
	assert.deepEqual(labels(hosted.layers), ['personal', 'github.com/o/work [work]', 'github.com/o/free']);
	assert.equal(hosted.hostedLayer, hosted.layers[1]);
	const noStore = sessionContext({ ...env, KALFA_AGENT: 'tools' }, project(repo('tools')));
	assert.deepEqual([labels(noStore.layers), noStore.agent?.agent.name, noStore.agent?.by, noStore.hostedLayer], [['personal', 'github.com/o/tools'], 'tools', 'host', undefined]);
	assert.deepEqual(labels(sessionContext({ ...env, KALFA_AGENT: 'infra' }, undefined).layers), ['personal', 'github.com/o/infra [infra]']);
	assert.deepEqual(labels(sessionContext(env, project(repo('free'))).layers), ['personal', 'github.com/o/free']);
});

test("--layer agent names the layer of the session's Agent, and is refused where the session has none", () => {
	const env = machine();
	assert.equal(layerName('agent'), 'agent');
	assert.throws(() => layerName('team'), /--layer is personal, project or agent, not 'team'/);
	assert.deepEqual(labels([layerFor(captureIo(repo('free'), { ...env, KALFA_AGENT: 'work' }), 'agent')]), ['github.com/o/work [work]']);
	assert.deepEqual(labels([layerFor(captureIo(repo('work'), env), 'agent')]), ['github.com/o/work']);
	assert.throws(() => layerFor(captureIo(repo('free'), { ...env, KALFA_AGENT: 'tools' }), 'agent'), /Agent tools has no store yet/);
	assert.throws(() => layerFor(captureIo(repo('free'), env), 'agent'), /this session has no Agent/);
});

test('kalfa agents list shows each Agent and this session\'s; --json pins the registry path, the Agents and the problems', async () => {
	const env = machine();
	const io = captureIo(repo('work'), env);
	assert.equal(await listAgents.run([], io), 0);
	assert.equal(
		io.stdout.join('\n'),
		[
			'Agents · 3',
			'',
			'infra       github.com/o/infra',
			'  systems   cluster',
			'work        github.com/o/work',
			'tools       no store yet',
			'\nThis session: Agent work (it owns this repository; store github.com/o/work), no role (the session host named none)',
		].join('\n'),
	);
	const json = captureIo(repo('free'), env);
	await listAgents.run(['--json'], json);
	assert.deepEqual(JSON.parse(json.stdout[0]!), {
		schema: 2,
		registry: registryPath(memoryHome(env)),
		agents: [
			{ name: 'infra', store: 'github.com/o/infra', systems: ['cluster'] },
			{ name: 'work', store: 'github.com/o/work', systems: [] },
			{ name: 'tools', systems: [] },
		],
		problems: [],
	});
	const twice = captureIo(repo('free'), machine(TWO_OWNERS));
	await listAgents.run(['--json'], twice);
	assert.deepEqual(JSON.parse(twice.stdout[0]!).problems, ['github.com/o/app has 2 owners (a, b); a repository has one']);
	const none = captureIo(repo('app'), machine(null));
	await listAgents.run([], none);
	assert.match(none.stdout[0]!, /^Agents · none here\n\nAdd one for a repository: kalfa agents add <folder>/);
});

test("kalfa setup doctor names each project of booster's list that no Agent owns, and goes on without booster", async () => {
	const env = machine();
	const work = repo('work');
	const free = repo('free');
	const doctor = async (projects: () => BoosterProject[] | undefined) => {
		const io = captureIo(work, env);
		await doctorCommand(adapters, () => [], () => pkg, new Map(), projects).run([], io);
		return factLines(io.stdout.join('\n'));
	};
	const out = await doctor(() => [
		{ name: 'work', dir: work },
		{ name: 'free', dir: free },
	]);
	assert.match(out, /^Agents: 3 in .*agents\.yaml: infra, work, tools$/m);
	assert.match(out, /^ {2}1 of booster's 2 projects have no owner; name one in the registry$/m);
	assert.match(out, /^ {4}no owner: free \(github.com\/o\/free\)$/m);
	assert.match(out, /^ {2}this session: Agent work \(it owns this repository/m);
	assert.match(await doctor(() => undefined), /booster is not installed: no owner check of its Project list/);
});

test("an Agent's rule goes to its Store's pack; kalfa setup build writes it once in the Store, and not where a host named the Agent", async () => {
	const env = machine();
	const hosted = { ...env, KALFA_AGENT: 'work' };
	const [store, free] = [repo('work'), repo('free')];
	const io = captureIo(free, hosted, 'Why: the apps stay alike.');
	await ruleCommand(adapters, () => []).run(['add', '--layer', 'agent', '--summary', 'Use pnpm in every app.'], io);
	assert.deepEqual(
		readPack(projectLayerOfKey(memoryHome(env), 'github.com/o/work')).map((r) => r.id),
		['use-pnpm-in-every-app'],
	);
	assert.match(io.stdout.join('\n'), /The repository of Agent work, github\.com\/o\/work, gets the rule as files at its own kalfa setup build; until then it loads from the session report there/);

	const caps = claudeAdapter.capabilities;
	await buildCommand(adapters, () => []).run([], captureIo(store, env));
	assert.match(readFileSync(join(store, '.claude/rules/kalfa-project/always.md'), 'utf8'), /^- Use pnpm in every app\.$/m);
	assert.ok(!existsSync(join(store, '.claude/rules/kalfa-agent')), 'the Store writes its pack once');
	assert.equal(sessionRules(project(store), env, 'claude', { project: claudeRules }, caps).inReport, 0, 'the files are current');

	await buildCommand(adapters, () => []).run([], captureIo(free, hosted));
	assert.ok(!existsSync(join(free, '.claude/rules/kalfa-agent')), 'no files in a folder the Agent does not own');
	const report = sessionRules(project(free), hosted, 'claude', { project: claudeRules }, caps);
	assert.match(report.context ?? '', /^Rules of the layer of Agent work \(github.com\/o\/work\) \(its Rule pack; no Agent of this folder, so no build writes them here\):\n- Use pnpm/m);
	assert.equal(report.notice, undefined, 'the report is the normal way there, not a fault');
});

test("kalfa setup build removes the rules an earlier build wrote for an Agent beside the repository's own, also where the host names an Agent", async () => {
	const env = machine();
	for (const [name, session] of [['app', env], ['free', { ...env, KALFA_AGENT: 'work' }]] as const) {
		const root = repo(name);
		const layer = projectLayerOfKey(memoryHome(env), `github.com/o/${name}`);
		await ruleCommand(adapters, () => []).run(['add', '--layer', 'project', '--summary', `A rule of ${name}.`], captureIo(root, session));
		assert.equal(readPack(layer).length, 1);
		// What the build of an Agent with several repositories left: files of its own, recorded with their hashes.
		const earlier = { '.claude/rules/kalfa-agent/always.md': '# Rules of the layer of Agent work\n\n- Use pnpm in every app.\n', '.claude/rules/kalfa-agent/paths/sql.md': 'A rule by path.\n', '.claude/skills/deploy/SKILL.md': 'A rule as a skill.\n' };
		const changed = '.claude/rules/kalfa-agent/paths/own.md';
		const state = readBuildState(root);
		for (const [path, text] of Object.entries({ ...earlier, [changed]: 'As kalfa wrote it.\n' })) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
			state.harnesses.claude!.files[path] = createHash('sha256').update(text).digest('hex');
		}
		writeBuildState(root, state);
		writeFileSync(join(root, changed), 'Changed by hand.\n');

		const io = captureIo(root, session);
		await buildCommand(adapters, () => []).run([], io);
		const lines = io.stdout.join('\n').split('\n');
		for (const path of Object.keys(earlier)) {
			assert.ok(!existsSync(join(root, path)), `${path} stayed in ${name}`);
			assert.ok(lines.includes(`  remove ${path}`), lines.join('\n'));
		}
		assert.ok(existsSync(join(root, '.claude/rules/kalfa-project/always.md')), "the repository's own rules stay");
		assert.ok(lines.includes(`  keep ${changed} (no Module writes it any more, but it was changed by hand)`), lines.join('\n'));
		assert.deepEqual(Object.keys(readBuildState(root).harnesses.claude!.files), ['.claude/rules/kalfa-project/always.md']);
	}
});

test("kalfa setup doctor says that a hosted Agent's rules load from the report, and does not send to a build that writes none", async () => {
	const env = machine();
	const free = repo('free');
	const hosted = { ...env, KALFA_AGENT: 'work' };
	await ruleCommand(adapters, () => []).run(['add', '--layer', 'agent', '--summary', 'Use pnpm in every app.'], captureIo(free, hosted));
	const io = captureIo(free, hosted);
	await doctorCommand(adapters, () => [], () => pkg, new Map(), () => undefined).run([], io);
	assert.match(io.stdout.join('\n'), /github\.com\/o\/work: 1 rule\(s\): 1 always, 0 by path, 0 skill\(s\)\n\s+claude: no rule files; the rules load from the session report/);
	assert.doesNotMatch(io.stdout.join('\n'), /run kalfa setup build/);
});

test('the session start names the Agent and its role in one line, first', async () => {
	const env = { ...machine(), KALFA_AGENT_ROLE: 'main' };
	const work = repo('work');
	const result = await coreModule.handlers['session.start']!(
		{ name: 'session.start', source: 'startup', harness: 'claude', cwd: work },
		{ project: project(work), settings: DEFAULT_SETTINGS, env, capabilities: new Set() } as never,
	);
	assert.match(result?.context ?? '', /^This session: Agent work \(it owns this repository; store github.com\/o\/work\), main session\.$/m);
	assert.ok(result?.context?.startsWith('This session: Agent work'), result?.context);
	assert.match(result?.notice ?? '', /^kalfa: Agent work \(main\)/);
});
