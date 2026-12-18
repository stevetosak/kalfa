// `kalfa setup build`: writes the files of the core Modules and of those that `kalfa.yaml` turns on, and
// the rules of the project layer from its Rule pack, for every harness whose
// Adapter has a project layout. It writes no other layer's rules: those of an
// Agent the session host names for a folder it does not own (ADR 0005) load from
// that session's report, and so do the rules that name a machine (ADR 0004).
// What an earlier build wrote and this one does not plan
// is removed; only the files of the core Modules are in every build.
import type { Adapter } from '../../adapters/adapter.ts';
import { applyHarness, type BuildOptions, type BuildState, fitCore, planHarness, readBuildState, readTree, type SkillBundle, writeBuildState } from '../../core/build.ts';
import { KalfaError } from '../../core/errors.ts';
import { layerTitle } from '../../core/memory/home.ts';
import { projectLayer } from '../../core/memory/homes.ts';
import type { ModuleDirs } from '../../core/module-dirs.ts';
import { listNotice, projectList } from '../../core/listed-modules.ts';
import { coreIn, loadModuleSource, modulesOn, type ModuleSource } from '../../core/module-source.ts';
import { isPrivateDirIgnored, PRIVATE_DIR } from '../../core/private-dir.ts';
import { type Project, PROJECT_FILE } from '../../core/project.ts';
import { planProjectFiles } from '../../core/rules/files.ts';
import { readPack } from '../../core/rules/pack.ts';
import { cacheRoot, composeThirdParty } from '../../core/third-party.ts';
import { type Command, parseCommandArgs } from '../command.ts';
import { plural, say } from '../output.ts';
import { requireProject } from '../project.ts';

/**
 * Every Module's skills, its own and the pinned third-party ones, composed
 * once for all harnesses. A pinned skill whose cached content no longer
 * matches the hash recorded for the same pin is refused.
 */
function composeSkills(sources: ModuleSource[], cache: string, previous: BuildState, offline: boolean, report: string[]) {
	const skills = new Map<string, SkillBundle[]>();
	const pins: BuildState['pins'] = {};
	for (const source of sources) {
		const bundles = source.skills.map((skill) => ({ name: skill.name, files: readTree(skill.dir) }));
		for (const pin of source.manifest['third-party']) {
			const { bundle, sha256 } = composeThirdParty(source, pin, cache, offline);
			const before = previous.pins[pin.name];
			const samePin = before?.source === pin.source && before.path === pin.path && before.commit === pin.commit;
			if (samePin && before.sha256 !== sha256) {
				throw new KalfaError(`${pin.name}: the cached copy of ${pin.source} at ${pin.commit.slice(0, 12)} differs from the hash kalfa recorded; remove the cache folder ${cache} and build again`);
			}
			if (before && !samePin) report.push(`pin ${pin.name}: ${before.commit.slice(0, 12)} → ${pin.commit.slice(0, 12)}`);
			if (!before) report.push(`pin ${pin.name}: ${pin.source} ${pin.path} at ${pin.commit.slice(0, 12)}`);
			pins[pin.name] = { source: pin.source, path: pin.path, commit: pin.commit, sha256 };
			bundles.push(bundle);
		}
		skills.set(source.name, bundles);
	}
	return { skills, pins };
}

export interface BuildRun {
	/** For the Operator: pin changes, then per harness its changes. */
	report: string[];
	/** Changes counted over all harnesses (unchanged files are not changes). */
	changes: number;
	state: BuildState;
	/** What of the core Modules is left out here, and why; no change waits for it. */
	notes: string[];
}

/** Plans, checks and (unless a dry run) writes the build of `project`. */
export function buildProject(
	project: Project,
	adapters: ReadonlyMap<string, Adapter>,
	moduleDirs: readonly string[],
	env: NodeJS.ProcessEnv,
	options: BuildOptions & { offline?: boolean } = {},
): BuildRun {
	if (!project.file) throw new KalfaError(`no ${PROJECT_FILE} in ${project.root}; run kalfa setup init`);
	if (!isPrivateDirIgnored(project.root)) throw new KalfaError(`git does not ignore ${PRIVATE_DIR}/, where kalfa records what it wrote; add \`${PRIVATE_DIR}/\` to .gitignore`);

	const sources = modulesOn(moduleDirs, project.file.modules).map((name) => loadModuleSource(moduleDirs, name));
	const previous = readBuildState(project.root);
	const report: string[] = [];
	const { skills, pins } = composeSkills(sources, cacheRoot(env), previous, options.offline ?? false, report);
	const notes: string[] = [];
	let changes = report.length;

	const layer = projectLayer(env, project);
	const pack = readPack(layer);

	const state: BuildState = { schema: 1, harnesses: { ...previous.harnesses }, pins };
	for (const adapter of adapters.values()) {
		if (!adapter.project) continue;
		const layout = adapter.project.rules;
		const rules = layout && { owner: layerTitle(layer), planned: planProjectFiles(layer, pack, layout, adapter.capabilities) };
		const { project: files } = adapter;
		const fitted = sources.map((source) => {
			const bundles = skills.get(source.name) ?? [];
			return source.manifest.kind === 'core' ? fitCore(project.root, files, source, bundles) : { source, skills: bundles, left: [] };
		});
		notes.push(...fitted.flatMap(({ source, left }) => (left.length ? [`${adapter.name}: the core Module ${source.name} is here without ${left.join(', ')}, which git does not ignore; add it to .gitignore to have it`] : [])));
		const skillsOf = new Map(fitted.map((fit) => [fit.source.name, fit.skills]));
		const planned = planHarness(fitted.map(({ source }) => source), files, (source) => skillsOf.get(source.name) ?? [], rules);
		const result = applyHarness(project.root, adapter.project, planned, previous.harnesses[adapter.name], options);
		const lines = result.report.filter((line) => !isUnchanged(line));
		changes += lines.length;
		report.push(`${adapter.name}:`, ...(result.report.length ? result.report : ['nothing to write']).map((line) => `  ${line}`));
		state.harnesses[adapter.name] = result.state;
	}
	if (!options.dryRun) writeBuildState(project.root, state);
	return { report, changes, state, notes };
}

const isUnchanged = (line: string): boolean => line.endsWith('unchanged');

/** A report of files for a person: what changed, with one line on how many stay as they are under each heading. */
export function changeLines(report: readonly string[]): string[] {
	const lines: string[] = [];
	let same = 0;
	const endPart = () => {
		if (same) lines.push(`  ${plural(same, 'file')} unchanged`);
		same = 0;
	};
	for (const line of report) {
		if (isUnchanged(line)) {
			same++;
			continue;
		}
		if (!line.startsWith(' ')) endPart();
		lines.push(line);
	}
	endPart();
	return lines;
}

export function buildCommand(adapters: ReadonlyMap<string, Adapter>, moduleDirs: ModuleDirs): Command {
	return {
		name: 'build',
		audience: 'person',
		summary: 'Write the files of the Modules and rules of this repository',
		usage: '[--dry-run] [--force]',
		options: [
			['--dry-run', 'shows the changes and writes nothing'],
			['--force', 'writes over a file that was changed by hand'],
		],
		old: [{ name: 'build' }],
		async run(args, io) {
			const { values } = parseCommandArgs(args, { 'dry-run': { type: 'boolean' }, force: { type: 'boolean' } });
			const project = requireProject(io);
			const dirs = moduleDirs(io.env);
			const run = buildProject(project, adapters, dirs, io.env, { dryRun: values['dry-run'], force: values.force });
			say(io, ...changeLines(run.report), ...run.notes.map((note) => `note: ${note}`));
			const notice = listNotice([projectList(project)], coreIn(dirs));
			if (notice) io.err(`kalfa: ${notice}`);
			if (values['dry-run']) say(io, 'dry run: nothing was written');
			return 0;
		},
	};
}
