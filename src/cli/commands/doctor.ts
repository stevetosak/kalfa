// `kalfa setup doctor`: what kalfa sees on this machine and in this repository. Where
// kalfa runs from, whether the harnesses' user settings hold what `kalfa
// setup install` writes (hooks, settings kalfa owns), whether the programs the hooks
// run are there, what the machine Modules' own steps would still change, the
// machine settings, the project file and its Plans, the
// Capabilities each harness lacks with what the Core and the Modules do
// without them, the size of the last session start's context against the
// harness's cap, each layer's Rule pack against its Instruction files, and
// whether the build is up to date, the Memory home with its format number,
// what stops a write there and the files there in an older form than it has, where the Task Records are and what stands wrong
// there, and the Agents: the registry, each project of
// booster's Project list with no owner, and this session's Agent (ADR 0005).
// A broken part is reported and the next part still runs; only a broken project
// file stops it.
// `--json` gives the harnesses alone, for a screen that sets kalfa up.
// `--smoke` runs the clean-state smoke instead (see smoke.ts).
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Adapter } from '../../adapters/adapter.ts';
import { ownersOf, placementProblems, readRegistries, registryPath, registryProblems, sessionAgentLine } from '../../core/agents.ts';
import { type BoosterProject, boosterProjects } from '../../core/booster.ts';
import { contextSizeLine, contextSizes } from '../../core/context-size.ts';
import { KalfaError } from '../../core/errors.ts';
import type { HomeSyncOf } from '../../core/home-sync.ts';
import { hookNodeLine } from '../../core/hook-node.ts';
import { readInstallState } from '../../core/install.ts';
import { allLayers, homeProblems, type Layer, oldFormFiles, projectKey, scanLayer } from '../../core/memory/home.ts';
import { isShared, type Place, placeOfProject, readsProjectAt, twoHomes } from '../../core/memory/homes.ts';
import { isLeftBehind, isPersonalLeftBehind, PERSONAL_LEFT_BEHIND } from '../../core/memory/share.ts';
import { machineName } from '../../core/machine-name.ts';
import { homeFormat } from '../../core/memory/home-format.ts';
import { holdsHere, machinesNamed, recordsHere } from '../../core/memory/on-machine.ts';
import { sessionContext, sessionLayers } from '../../core/memory/session-layers.ts';
import type { MachineStep } from '../../core/machine-step.ts';
import { type ModuleDirs, moduleDirOrigin } from '../../core/module-dirs.ts';
import { currentNames, defaultsOn, listNotice, machineList, projectList } from '../../core/listed-modules.ts';
import { coreIn, loadModuleSource, MODULE_FILE, moduleFolders, type ModuleManifest, machineModulesOn, modulesOn } from '../../core/module-source.ts';
import { findPlans, isOpenPlan } from '../../core/plans.ts';
import { AGENTS_FILE, loadProject, type Project, PROJECT_FILE } from '../../core/project.ts';
import { OLD_NAME_DAYS, type OldNameUse, oldNamesUsed } from '../../core/old-names.ts';
import { onPath } from '../../core/path-lookup.ts';
import { mainCheckout, statePath } from '../../core/private-dir.ts';
import { planProjectFiles, staleFiles } from '../../core/rules/files.ts';
import { type PackRule, SKILL_FILE, scanPack } from '../../core/rules/pack.ts';
import { applyUserRules, planUserRules } from '../../core/rules/user-files.ts';
import { loadSettings, memoryBudgets, settingsPath } from '../../core/settings.ts';
import { samePath } from '../../core/same-path.ts';
import { installedSkills, skillRefs } from '../../core/skill-refs.ts';
import { strayFiles } from '../../core/task-migration.ts';
import { knownCheckouts, MOVE_RECORDS, outsideLayer } from '../../core/task-checkouts.ts';
import { checkoutStore, isInCheckout, markdownIn, readPlace, tasksLayer } from '../../core/task-store.ts';
import { coreNeeds } from '../../modules/core.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { type HarnessJson, jsonOption, printJson } from '../json.ts';
import { plural, printFacts, printTitle } from '../output.ts';
import { runSmoke } from '../smoke.ts';
import { version } from '../version.ts';
import { buildProject } from './build.ts';
import { installWants, pendingInstall } from './install.ts';
import { LINKED, linkTarget } from './link.ts';

/** How wide the names of the parts are: each is printed as soon as it is known. */
const NAMES = 'old command names'.length;

/** Runs one part; a kalfa error becomes a line instead of stopping the report. */
function part(io: Io, label: string, run: () => string[]): void {
	try {
		printFacts(io, [[label, run().filter((line, i) => i || line)]], NAMES);
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		printFacts(io, [[label, `problem: ${error.message}`]], NAMES);
	}
}

function installMode(env: NodeJS.ProcessEnv, packageRoot: string): string {
	for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
		const path = join(dir, 'kalfa');
		if (!existsSync(path)) continue;
		const target = linkTarget(path);
		if (target && samePath(target, join(packageRoot, 'dist', LINKED.kalfa))) return `linked to this checkout (${path})`;
		return target ? `${path} links to ${target}` : `installed at ${path}`;
	}
	return 'kalfa is not on PATH';
}

/** Per harness, whether its user settings are what `kalfa setup install` writes, and the changes it would make. */
function userSettingLines(adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv, moduleDirs: ModuleDirs, packageRoot: string, steps: ReadonlyMap<string, MachineStep>): string[] {
	const lines = pendingInstall(adapters, env, installWants(env, moduleDirs, packageRoot, steps)).flatMap(({ harness, changes }) =>
		changes.length ? [`${harness}: ${changes.length} change(s) waiting; run kalfa setup install`, ...changes.map((c) => `  ${c}`)] : [`${harness}: up to date`],
	);
	return ['', ...lines];
}

/** Per harness, whether kalfa is installed there and what an install would change. */
function harnessesJson(adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv, moduleDirs: ModuleDirs, packageRoot: string, steps: ReadonlyMap<string, MachineStep>): HarnessJson[] {
	const { HOME } = env;
	if (!HOME) throw new KalfaError('HOME is not set');
	const state = readInstallState(env);
	return [...adapters.values()].flatMap((adapter) => {
		if (!adapter.user) return [];
		const harness = { name: adapter.name, settings: join(HOME, adapter.user.settings), installed: state.harnesses[adapter.name] !== undefined };
		try {
			const changes = pendingInstall(new Map([[adapter.name, adapter]]), env, installWants(env, moduleDirs, packageRoot, steps)).flatMap((pending) => pending.changes);
			return [{ ...harness, changes }];
		} catch (error) {
			if (!(error instanceof KalfaError)) throw error;
			return [{ ...harness, changes: [], problem: error.message }];
		}
	});
}

/** The programs kalfa's hooks run: the Node for a PATH without one, and what each harness's scripts miss on this PATH. */
function hookProgramLines(adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv): string[] {
	const missing = [...adapters.values()].flatMap((adapter) =>
		(adapter.user?.programs ?? []).filter(({ name }) => !onPath(env, name)).map(({ name, without }) => `${adapter.name}: ${name} is not on PATH: ${without}`),
	);
	return ['', `Node: ${hookNodeLine(env)}`, ...missing];
}

/** Per machine Module that is on and has a step, what its install would do now (a dry run). */
function machineStepLines(env: NodeJS.ProcessEnv, moduleDirs: ModuleDirs, steps: ReadonlyMap<string, MachineStep>): string[] {
	const lines: string[] = [];
	const dirs = moduleDirs(env);
	for (const name of machineModulesOn(dirs, loadSettings(env))) {
		const step = steps.get(name);
		if (!step) continue;
		try {
			const report = step.install({ env, moduleDir: loadModuleSource(dirs, name).dir, dryRun: true });
			lines.push(...report.map((line) => `${name}: ${line}`));
		} catch (error) {
			lines.push(`${name}: problem: ${(error as Error).message}`);
		}
	}
	return lines.length ? ['', ...lines] : ['none'];
}

function capabilityLines(project: Project | undefined, adapters: ReadonlyMap<string, Adapter>, dirs: readonly string[]): string[] {
	const needs: Array<{ owner: string } & ModuleManifest['needs'][number]> = coreNeeds.map((need) => ({ owner: 'core', ...need }));
	for (const name of modulesOn(dirs, project?.file?.modules ?? [])) {
		needs.push(...loadModuleSource(dirs, name).manifest.needs.map((need) => ({ owner: name, ...need })));
	}
	const lines: string[] = [];
	for (const adapter of adapters.values()) {
		const off = needs.filter((need) => !adapter.capabilities.has(need.capability));
		lines.push(off.length ? `${adapter.name}: ${off.length} off` : `${adapter.name}: all on`);
		for (const need of off) lines.push(`  ${need.owner} without ${need.capability}: ${need.without}`);
	}
	return ['', ...lines];
}

/** Each Module folder in order with the Modules it holds, with a missing one and a Module name in two folders flagged. */
function moduleFolderLines(dirs: readonly string[], env: NodeJS.ProcessEnv): string[] {
	const lines = dirs.map((dir, i) => {
		if (!existsSync(dir)) return `${dir} (${moduleDirOrigin(i, env)}): problem: not found`;
		const names = moduleFolders([dir]);
		return `${dir} (${moduleDirOrigin(i, env)}): ${names.length ? names.join(', ') : 'no Modules'}`;
	});
	const twice = moduleFolders(dirs).filter((name) => dirs.filter((dir) => existsSync(join(dir, name, MODULE_FILE))).length > 1);
	return [`${dirs.length} (kalfa setup modules says what each Module does)`, ...lines, ...twice.map((name) => `problem: Module '${name}' is in more than one folder`)];
}

/**
 * Per harness: the skill references in the instruction files it reads that
 * none of its skills answers, without the names `kalfa.yaml` ignores.
 */
function skillRefLines(root: string, env: NodeJS.ProcessEnv, adapters: ReadonlyMap<string, Adapter>, ignored: ReadonlySet<string>): string[] {
	if (!env.HOME) throw new KalfaError('HOME is not set; kalfa cannot find the installed skills');
	const lines: string[] = [];
	for (const adapter of adapters.values()) {
		if (!adapter.skills) continue;
		const known = new Set([...installedSkills(adapter.skills.sources(env.HOME, root)), ...adapter.skills.builtins]);
		const files = [...new Set([AGENTS_FILE, adapter.project?.instructions?.file ?? AGENTS_FILE])].filter((file) => existsSync(join(root, file)));
		const all = files.flatMap((file) => skillRefs(readFileSync(join(root, file), 'utf8')).map((ref) => ({ file, ...ref })));
		const refs = all.filter((ref) => !ignored.has(ref.name));
		const missing = refs.filter((ref) => !known.has(ref.name));
		const skipped = all.length - refs.length ? ` (${all.length - refs.length} ignored)` : '';
		lines.push(`${adapter.name}: ${missing.length ? `${missing.length} of ${refs.length} not found` : `${refs.length} found`}${skipped}`);
		for (const ref of missing) lines.push(`  ${ref.file}:${ref.line}: ${ref.name}`);
		if (missing.length) lines.push(`  (not a skill? add it to skill-refs: {ignore: [...]} in ${PROJECT_FILE})`);
	}
	return ['', ...lines];
}

/** Whether one harness's Instruction files of a layer hold its Rule pack as it is now. */
function ruleFileLines(adapter: Adapter, layer: Layer, pack: PackRule[], project: Project | undefined, env: NodeJS.ProcessEnv): string[] {
	if (layer.local) return [`${adapter.name}: in no file; they load from the session report of the Local projects`];
	if (layer.name === 'personal') {
		const layout = adapter.user?.rules;
		if (!layout || !adapter.capabilities.has('instruction-file') || !env.HOME) return [`${adapter.name}: no rule files; the rules load from the session report`];
		const owned = readInstallState(env).harnesses[adapter.name]?.rules;
		if (!owned) return [`${adapter.name}: no rule files yet; run kalfa setup install (until then the rules load from the session report)`];
		const { problems: _, ...planned } = planUserRules(env, { layout, capabilities: adapter.capabilities });
		const result = applyUserRules(env.HOME, layout, planned, owned, true);
		return result.changed ? [`${adapter.name}: files missing or changed; run kalfa setup install`, ...result.report.map((line) => `  ${line}`)] : [`${adapter.name}: files current`];
	}
	const layout = adapter.project?.rules;
	// No build writes the rules of an Agent the session host named for this folder.
	if (!layout || !project || layer.agent) return [`${adapter.name}: no rule files; the rules load from the session report`];
	const planned = planProjectFiles(layer, pack, layout, adapter.capabilities);
	const { missing, changed } = staleFiles(project.root, planned.files);
	missing.push(...planned.skills.filter((skill) => !existsSync(join(project.root, skill.target, SKILL_FILE))).map((skill) => skill.target));
	if (!missing.length && !changed.length) return [`${adapter.name}: files current`];
	return [
		`${adapter.name}: ${missing.length} missing, ${changed.length} changed; run kalfa setup build (until then the rules load from the session report)`,
		...missing.map((path) => `  missing ${path}`),
		...changed.map((path) => `  changed ${path}`),
	];
}

/** Per layer this directory sees: its Rule pack, the rule records not moved yet, the count limit, and each harness's files. */
function ruleLines(project: Project | undefined, adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv): string[] {
	const budgets = memoryBudgets(loadSettings(env));
	const here = holdsHere(env);
	const lines: string[] = [];
	for (const layer of sessionLayers(env, project)) {
		const { rules: pack, problems } = scanPack(layer);
		const rules = pack.filter(here);
		const elsewhere = pack.length - rules.length;
		const forms = (form: PackRule['form']) => rules.filter((r) => r.form === form).length;
		lines.push(`${layer.label}: ${rules.length ? `${rules.length} rule(s): ${forms('always')} always, ${forms('path')} by path, ${forms('skill')} skill(s)` : 'no rules'}${elsewhere ? `; ${elsewhere} more of another machine` : ''}`);
		for (const problem of problems) lines.push(`  problem: ${problem}`);
		const own = layer.name === 'project' ? rules.filter((r) => r.machine !== undefined).length : 0;
		if (own) lines.push(`  ${own} of them on this machine only: in no file of the repository, they load from the session report`);
		const records = recordsHere(scanLayer(layer).records, here).filter((r) => r.header.type === 'rule' && r.header.status === 'active').length;
		if (records) lines.push(`  ${records} active rule record(s) still in memory; kalfa rules migrate moves them into the Rule pack`);
		const limit = budgets[layer.name].rules;
		if (forms('always') > limit) lines.push(`  warning: ${forms('always')} rules load always (limit ${limit}); give a rule its paths or the skill form, or merge rules`);
		if (!rules.length) continue;
		for (const adapter of adapters.values()) lines.push(...ruleFileLines(adapter, layer, rules, project, env).map((line) => `  ${line}`));
	}
	return ['', ...lines];
}

/** This machine's name, where it comes from, and what a change of it does to the names that are written. */
function machineLine(env: NodeJS.ProcessEnv): string {
	const { name, from } = machineName(env);
	const change = 'after a change of it, the sessions and Sections written before count as those of another machine';
	return from === 'settings' ? `this machine: ${name} (machine: in the machine settings; ${change})` : `this machine: ${name} (from the hostname; ${change}, so machine: ${name} in the machine settings keeps it)`;
}

/** How many records and rules here hold on one machine only, by its name, so a wrong name is seen; no line when none does. */
function oneMachineLines(env: NodeJS.ProcessEnv, project: Project | undefined): string[] {
	const named = [...machinesNamed(sessionLayers(env, project))];
	return named.length ? [`records and rules here that hold on one machine only: ${named.map(([machine, count]) => `${machine} ${count}`).join(', ')}`] : [];
}

/** This machine's name and, with a sync list, the known projects by the home their memory is in. A Shared project's doctor names no Local one. */
function syncLines(env: NodeJS.ProcessEnv, project: Project | undefined, projects: () => BoosterProject[] | undefined, state: readonly string[]): string[] {
	const machine = [machineLine(env), ...oneMachineLines(env, project)];
	const homes = twoHomes(env);
	if (!homes) return ['', ...machine, 'no sync list, so one Memory home and nothing is shared: the sync is not set up (kalfa sync init)'];
	const { place, key } = sessionContext(env, project);
	const known = [...projectKeys(homes.shared), ...projectKeys(homes.local), ...readRegistries([homes.shared, homes.local]).flatMap((a) => a.store ?? []), ...(projects() ?? []).map((p) => projectKey(p.dir)), ...(key ? [key] : [])];
	const keys = [...new Set(known)].sort();
	const shared = keys.filter((k) => isShared(env, k));
	const line = (what: string, list: readonly string[]) => `${what}: ${list.length ? list.join(', ') : 'none'}`;
	const left = shared.filter((k) => (place.kind === 'local' || k === key) && isLeftBehind(env, k));
	return [
		'',
		...machine,
		line('sync list', homes.list),
		...(state.length ? state : ['the sync is off or not set up, so nothing is sent and nothing comes in: kalfa sync init shows how it starts']),
		line('Shared projects', shared),
		...(place.kind === 'local' ? [line('Local projects', keys.filter((k) => !shared.includes(k)))] : []),
		...(isPersonalLeftBehind(env) ? [`problem: ${PERSONAL_LEFT_BEHIND}`] : []),
		...left.map((k) => `problem: ${k} is on the sync list, but its memory is still in the Local home; run kalfa sync add in that repository`),
	];
}

/** How the sync of this machine stands, and what the others last said of themselves; none on one that does not sync, and with settings that cannot be read, which their own part says. */
async function syncState(env: NodeJS.ProcessEnv, homeSyncOf: HomeSyncOf | undefined): Promise<string[]> {
	try {
		const view = (await homeSyncOf?.(env, loadSettings(env)))?.view();
		return view ? [view.line, ...(view.held ?? []), ...(view.machines ?? [])] : [];
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return [];
	}
}

/** Where the Task Records of this repository are, and what stands wrong in the repositories kalfa knows here. A Shared project's session names no Local one. */
function taskRecordLines(env: NodeJS.ProcessEnv, project: Project | undefined, projects: () => BoosterProject[] | undefined): string[] {
	const place = placeOfProject(env, project);
	const here = project && mainCheckout(project.root);
	const mains = knownCheckouts(env, [...(here ? [here] : []), ...(projects() ?? []).map((p) => p.dir)]).filter((main) => main === here || readsProjectAt(env, place, main));
	const old = mains.filter((main) => isInCheckout(env, main));
	const lines = old.map((main) => `not in the Memory home yet: ${main} (${plural(markdownIn(checkoutStore(main).tasks).length, 'record')}); there: ${MOVE_RECORDS}`);
	for (const main of mains.filter((dir) => readPlace(env, dir))) {
		const strays = strayFiles(main);
		if (strays.length) lines.push(`problem: ${plural(strays.length, 'file')} in the old place, which no command reads: ${strays.map((file) => statePath(main, file)).join(', ')}`);
		const where = outsideLayer(env, main);
		if (where) lines.push(`problem: those of ${main} are ${where}; there: ${MOVE_RECORDS}`);
	}
	const own = here && (old.includes(here) ? statePath(here) : tasksLayer(env, here).dir);
	return [own ? `in ${own}` : lines.length ? '' : 'nothing stands wrong', ...lines];
}

const projectKeys = (home: string): string[] => allLayers(home).flatMap((layer) => (layer.name === 'project' ? [layer.label] : []));

/** The homes this directory's session reads: the one there is, or each by its name. */
function homesLines({ kind, reads }: Place): string[] {
	if (!kind) return homeLines(reads[0]!);
	const names = kind === 'shared' ? ['Shared home'] : ['Shared home', 'Local home'];
	return [
		'',
		...reads.flatMap((home, i) => {
			const [first, ...rest] = homeLines(home);
			return [`${names[i]}: ${first}`, ...rest.map((line) => `  ${line}`)];
		}),
	];
}

/** Where a Memory home is, its format number, and what stands in the way of a write or a read there. */
function homeLines(home: string): string[] {
	if (!existsSync(home)) return [`${home} (none yet; the first write makes it)`];
	const problems = homeProblems(home);
	if (problems.length) return [home, ...problems.map((p) => `problem: ${p}`)];
	return [`${home} (format: ${homeFormat(home) ?? 'none yet; the next write adds it'})`, ...oldFormLines(home)];
}

/** The cards and deferred items in a home with Notes that are in their old form, from an older booster or a sync; they are read as Notes. */
function oldFormLines(home: string): string[] {
	const old = oldFormFiles(home);
	return old.length ? [`${plural(old.length, 'file')} in the form from before the Notes; the first change of one writes it as a Note:`, ...old.map((path) => `  ${path}`)] : [];
}

/** The registry, its problems, the projects of booster's list that no Agent owns, and this session's Agent. */
function agentLines(env: NodeJS.ProcessEnv, project: Project | undefined, projects: () => BoosterProject[] | undefined): string[] {
	const { agent, notes, place } = sessionContext(env, project);
	const agents = readRegistries(place.reads);
	if (!agents.length) return [`none (no Agents in ${place.reads.map(registryPath).join(' or ')})`];
	const held = place.reads.flatMap((home) => {
		const names = agents.filter((a) => a.home === home).map((a) => a.name);
		return names.length ? [`${names.length} in ${registryPath(home)}: ${names.join(', ')}`] : [];
	});
	const lines = [...(held.length > 1 ? ['', ...held] : held), ...[...registryProblems(agents), ...placementProblems(env, place, agents)].map((p) => `problem: ${p}`)];
	// A Shared project's session names no Local project.
	const listed = projects()
		?.map((p) => ({ ...p, key: projectKey(p.dir) }))
		.filter((p) => place.kind !== 'shared' || isShared(env, p.key));
	if (!listed) lines.push("booster is not installed: no owner check of its Project list");
	else {
		const unowned = listed.filter((p) => !ownersOf(agents, p.key).length);
		lines.push(unowned.length ? `${unowned.length} of booster's ${listed.length} projects have no owner; name one in the registry` : `each of booster's ${listed.length} projects has an owner`);
		lines.push(...unowned.map((p) => `  no owner: ${p.name} (${p.key})`));
	}
	lines.push(agent ? `this session: ${sessionAgentLine(agent)}` : 'this session: no Agent', ...notes.map((n) => `note: ${n}`));
	return lines;
}

/** What to change in the `modules:` lists; settings that cannot be read have their problem in the part on them. */
function listedNotice(env: NodeJS.ProcessEnv, project: Project | undefined, moduleDirs: ModuleDirs): string | undefined {
	try {
		return listNotice([machineList(loadSettings(env)), projectList(project)], coreIn(moduleDirs(env)));
	} catch (error) {
		if (error instanceof KalfaError) return undefined;
		throw error;
	}
}

/** The old names that ran here in the last days; the last step of ADR 0007 waits until there is none. */
const oldNameLines = (uses: readonly OldNameUse[]): string[] => [
	`${uses.length} in use in the last ${OLD_NAME_DAYS} days; whoever calls one takes the name that kalfa says after it`,
	...uses.map(({ name, count, last }) => `kalfa ${name}: ${plural(count, 'time')}, last on ${last}`),
];

export function doctorCommand(
	adapters: ReadonlyMap<string, Adapter>,
	moduleDirs: ModuleDirs,
	packageRoot: () => string,
	steps: ReadonlyMap<string, MachineStep> = new Map(),
	projects: () => BoosterProject[] | undefined = boosterProjects,
	homeSyncOf?: HomeSyncOf,
): Command {
	return {
		name: 'doctor',
		audience: 'person',
		summary: 'Check kalfa on this machine and in this repository',
		old: [{ name: 'doctor' }],
		usage: ['[--json]', '--smoke'],
		options: [
			['--json', 'whether kalfa is installed in each harness, and what an install would change'],
			['--smoke', 'installs, uses and removes this kalfa in a throw-away HOME and repository'],
		],
		async run(args, io) {
			const { values } = parseCommandArgs(args, { ...jsonOption, smoke: { type: 'boolean' } });
			if (values.smoke && values.json) throw new UsageError('--smoke has no --json');
			if (values.smoke) return runSmoke(packageRoot(), io);
			if (values.json) {
				printJson(io, { version, harnesses: harnessesJson(adapters, io.env, moduleDirs, packageRoot(), steps) });
				return 0;
			}
			printTitle(io, `kalfa ${version} · ${packageRoot()}`);
			const fact = (name: string, value: string) => printFacts(io, [[name, value]], NAMES);
			part(io, 'install', () => [installMode(io.env, packageRoot())]);
			part(io, 'user settings', () => userSettingLines(adapters, io.env, moduleDirs, packageRoot(), steps));
			part(io, 'hook programs', () => hookProgramLines(adapters, io.env));
			part(io, 'machine steps', () => machineStepLines(io.env, moduleDirs, steps));
			const path = settingsPath(io.env);
			part(io, 'machine settings', () => {
				const settings = loadSettings(io.env);
				const byDefault = defaultsOn(settings).filter((name) => !currentNames(settings.modules).includes(name));
				const lists = [`Modules: ${settings.modules.length ? settings.modules.join(', ') : 'none'}`, ...(byDefault.length ? [`on by default: ${byDefault.join(', ')}`] : []), ...(settings['modules-off']?.length ? [`turned off: ${settings['modules-off'].join(', ')}`] : [])];
				return [`${path}${existsSync(path) ? '' : ' (not found, defaults)'}; ${lists.join('; ')}`];
			});
			part(io, 'Module folders', () => moduleFolderLines(moduleDirs(io.env), io.env));

			const project = loadProject(io.cwd);
			const listed = listedNotice(io.env, project, moduleDirs);
			if (listed) part(io, 'Module names', () => [listed]);
			const uses = oldNamesUsed(io.env);
			if (uses.length) part(io, 'old command names', () => oldNameLines(uses));
			const state = await syncState(io.env, homeSyncOf);
			part(io, 'sync', () => syncLines(io.env, project, projects, state));
			part(io, 'Memory home', () => homesLines(placeOfProject(io.env, project)));
			part(io, 'Task Records', () => taskRecordLines(io.env, project, projects));
			part(io, 'Agents', () => agentLines(io.env, project, projects));
			if (!project) {
				part(io, 'rules', () => ruleLines(undefined, adapters, io.env));
				fact('project', 'none (not in a git repository)');
				return 0;
			}
			part(io, 'rules', () => ruleLines(project, adapters, io.env));
			fact('project', project.root);
			if (!project.file) fact('project file', `none (no ${PROJECT_FILE}, so the core Modules only)`);
			else {
				const { file } = project;
				fact('project file', `${PROJECT_FILE} schema ${file.schema}; Modules: ${file.modules.length ? file.modules.join(', ') : 'none'}`);
				if (file.plans.length) {
					part(io, 'Plans', () => {
						const { plans, problems } = findPlans(project.root, file.plans);
						return [`${plans.length} found, ${plans.filter(isOpenPlan).length} open (${file.plans.join(', ')})`, ...problems.map((p) => `problem: ${p}`)];
					});
				}
			}
			part(io, 'Capabilities', () => capabilityLines(project, adapters, moduleDirs(io.env)));
			part(io, 'session context', () => {
				const sizes = Object.entries(contextSizes(io.env, project.root));
				return sizes.length ? ['', ...sizes.map(([harness, size]) => contextSizeLine(harness, size))] : ['no session start recorded in this repository yet'];
			});
			part(io, 'skill references', () => skillRefLines(project.root, io.env, adapters, new Set(project.file?.['skill-refs']?.ignore)));
			if (project.file) {
				part(io, 'build', () => {
					const run = buildProject(project, adapters, moduleDirs(io.env), io.env, { dryRun: true, offline: true });
					if (!run.changes) return ['up to date', ...run.notes];
					return [`${run.changes} change(s) waiting; run kalfa setup build`, ...run.report, ...run.notes];
				});
			}
			return 0;
		},
	};
}
