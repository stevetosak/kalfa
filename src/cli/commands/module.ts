// `kalfa module`: the Modules this machine can turn on. `list` shows each one
// by its Module folder, with its kind, what turns it on here and its description, so a
// new project can choose its Modules without reading the folders.
import { type ModuleCatalog, moduleCatalog, type ModuleEntry } from '../../core/module-catalog.ts';
import { type ModuleDirs, moduleDirOrigin } from '../../core/module-dirs.ts';
import type { ModuleSwitch } from '../../core/modules.ts';
import { loadProject, type Project, PROJECT_FILE } from '../../core/project.ts';
import { loadSettings, settingsPath } from '../../core/settings.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { jsonOption, moduleJson, printJson } from '../json.ts';

const SWITCH_LABELS: Record<ModuleSwitch, string> = { core: 'always, in every repository', machine: 'machine settings', project: PROJECT_FILE };

const stateOf = (module: ModuleEntry) => (module.on.length ? `on (${module.on.map((on) => SWITCH_LABELS[on]).join(', ')})` : 'off');

function moduleLines(module: ModuleEntry): string[] {
	if (module.problem) return [`  ${module.name}: problem: ${module.problem}`];
	return [`  ${module.name}: ${module.kind}, ${stateOf(module)}`, `    ${module.description!.replace(/\s+/g, ' ')}`];
}

/** The Modules under the Module folder each comes from, in the order kalfa reads the folders. */
function catalogLines(catalog: ModuleCatalog, dirs: readonly string[], env: NodeJS.ProcessEnv): string[] {
	return dirs.flatMap((dir, i) => {
		const held = catalog.modules.filter((module) => module.folder === dir);
		return held.length ? [`${dir} (${moduleDirOrigin(i, env)})`, ...held.flatMap(moduleLines)] : [];
	});
}

/** Where each Module is turned on, for the place the command runs in. */
function howToTurnOn(project: Project | undefined, env: NodeJS.ProcessEnv): string[] {
	const machine = `The modules: of the machine settings (${settingsPath(env)}) are on in every repository.`;
	if (!project) return [machine, 'Not in a repository: only the machine settings turn Modules on here.'];
	if (!project.file) return [machine, `This repository has no ${PROJECT_FILE}: kalfa init --module <name> turns Modules on for it.`];
	return [machine, `To turn a Module on for this repository: add it to modules: in ${PROJECT_FILE}, then run kalfa build.`];
}

function listModules(moduleDirs: ModuleDirs) {
	return async (args: string[], io: Io): Promise<number> => {
		const { values } = parseCommandArgs(args, jsonOption);
		const dirs = moduleDirs(io.env);
		const project = loadProject(io.cwd);
		const catalog = moduleCatalog(dirs, loadSettings(io.env), project);
		if (values.json) {
			printJson(io, { modules: catalog.modules.map(moduleJson), problems: catalog.problems });
			return 0;
		}
		const lines = catalogLines(catalog, dirs, io.env);
		io.out([...(lines.length ? lines : ['no Modules in the Module folders']), '', ...howToTurnOn(project, io.env)].join('\n'));
		if (catalog.notice) io.err(`kalfa: ${catalog.notice}`);
		for (const problem of catalog.problems) io.err(`kalfa: ${problem}`);
		return 0;
	};
}

export function moduleCommand(moduleDirs: ModuleDirs): Command {
	const subcommands: Record<string, (args: string[], io: Io) => Promise<number>> = { list: listModules(moduleDirs) };
	return {
		summary: 'List the Modules this machine can turn on: their Module folder, their kind (a core Module is always on), what turns each on here, and what each does',
		usage: 'kalfa module list [--json]',
		async run(args, io) {
			const [sub, ...rest] = args;
			const run = sub && Object.hasOwn(subcommands, sub) ? subcommands[sub] : undefined;
			if (!run) throw new UsageError(sub ? `unknown subcommand '${sub}'` : 'give a subcommand');
			return run(rest, io);
		},
	};
}
