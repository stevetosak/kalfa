// `kalfa setup modules`: the Modules this machine can turn on, a line for each,
// with what turns it on here. With a name it shows that Module alone: its
// folder and its long description too.
import { KalfaError } from '../../core/errors.ts';
import { moduleCatalog, type ModuleEntry } from '../../core/module-catalog.ts';
import { type ModuleDirs, moduleDirOrigin } from '../../core/module-dirs.ts';
import type { ModuleDefinition, ModuleSwitch } from '../../core/modules.ts';
import { loadProject, type Project, PROJECT_FILE } from '../../core/project.ts';
import { loadSettings, type Settings } from '../../core/settings.ts';
import { type Command, type ModuleCommands, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { jsonOption, moduleJson, printJson } from '../json.ts';
import { type Item, printDetail, printList, say } from '../output.ts';

const SWITCH_LABELS: Record<ModuleSwitch, string> = { core: 'core', machine: 'machine settings', default: 'default', project: PROJECT_FILE };

/** A Module as a person sees it: one of a Module folder, or a part of kalfa itself that has none, such as setup. */
interface Shown {
	name: string;
	summary: string;
	/** What turns it on here; empty when it is off. */
	on: readonly ModuleSwitch[];
	entry?: ModuleEntry;
	/** The command that sets the Module up, where it is on and does nothing before that. */
	setupWith?: string;
}

/** Whether a Module that needs a setup of its own has it; `undefined` for any other. */
export type SetupOf = (name: string) => { command: string; done: boolean } | undefined;

export const setupIn = (registry: ReadonlyMap<string, ModuleDefinition>, machine: Settings): SetupOf => (name) => {
	const setup = registry.get(name)?.setup;
	return setup && { command: setup.command, done: setup.isDone(machine) };
};

const isCore = ({ on }: Shown): boolean => on.includes('core');

/** The core Modules first, as in the help, then those that are on, then the others. */
const rankOf = (module: Shown): number => (isCore(module) ? 0 : module.on.length ? 1 : 2);

function shownModules(entries: readonly ModuleEntry[], branches: readonly ModuleCommands[], setupOf: SetupOf): Shown[] {
	const branchOf = (name: string) => branches.find((branch) => branch.name === name);
	const place = (name: string) => branches.findIndex((branch) => branch.name === name) >>> 0;
	const own = branches.filter(({ core, name }) => core && !entries.some((entry) => entry.name === name)).map(({ name, summary }): Shown => ({ name, summary, on: ['core'] }));
	const all = [...own, ...entries.map((entry): Shown => ({ name: entry.name, summary: branchOf(entry.name)?.summary ?? entry.summary ?? '', on: entry.on, entry, setupWith: entry.on.length && setupOf(entry.name)?.done === false ? setupOf(entry.name)!.command : undefined }))];
	return all.sort((a, b) => rankOf(a) - rankOf(b) || place(a.name) - place(b.name) || a.name.localeCompare(b.name));
}

const turnedOnBy = ({ on }: Shown): string => on.map((each) => SWITCH_LABELS[each]).join(', ');

const stateOf = ({ entry, on }: Shown): string => (entry?.problem ? 'problem' : on.length ? 'on' : 'off');

const NOT_SET_UP = 'not set up, so it does nothing yet';

const adviceOf = ({ entry, on }: Shown): string | undefined => (entry?.advice && !on.length ? `${entry.advice.recommended ? 'recommended' : 'not recommended'}: ${entry.advice.why}` : undefined);

function itemOf(module: Shown): Item {
	const advice = adviceOf(module);
	const more: [string, string][] = [...(module.setupWith ? [['next', `${NOT_SET_UP}: ${module.setupWith}`] as [string, string]] : []), ...(advice ? [['advice', advice] as [string, string]] : [])];
	return { state: stateOf(module), id: module.name, facts: [turnedOnBy(module)], text: module.entry?.problem ?? module.summary, more };
}

/** How a Module is turned on, for the place the command runs in. */
function howToTurnOn(project: Project | undefined): string[] {
	const machine = 'Turn one on or off for this machine: kalfa setup enable <name>, kalfa setup disable <name>';
	if (!project) return [machine];
	if (!project.file) return [machine, `Turn one on for this repository: kalfa setup init --module <name>, since it has no ${PROJECT_FILE}`];
	return [machine, `Turn one on for this repository: add it to modules: in ${PROJECT_FILE}, then kalfa setup build`];
}

function printModules(io: Io, modules: readonly Shown[], project: Project | undefined): void {
	const count = (state: string) => modules.filter((module) => stateOf(module) === state).length;
	const counts = [`${count('on')} on`, `${count('off')} off`, ...(count('problem') ? [`${count('problem')} with a problem`] : [])];
	printList(io, { title: ['Modules', counts.join(', ')], groups: [{ items: modules.map(itemOf) }], after: howToTurnOn(project) });
}

function printModule(io: Io, module: Shown, dirs: readonly string[], project: Project | undefined): void {
	const { name, summary, entry } = module;
	const how = isCore(module) ? 'core, always in every repository' : turnedOnBy(module);
	printDetail(io, {
		title: summary ? `${name} · ${summary}` : name,
		facts: [
			['state', module.on.length ? `on (${how})` : 'off'],
			['folder', entry && `${entry.folder} (${moduleDirOrigin(dirs.indexOf(entry.folder), io.env)})`],
			['problem', entry?.problem],
			['next', module.setupWith && `${NOT_SET_UP}: ${module.setupWith}`],
			['advice', adviceOf(module)],
		],
	});
	if (entry?.description) say(io, '', entry.description.replace(/\s+/g, ' '));
	if (!module.on.length) say(io, '', ...howToTurnOn(project));
}

/** `branches`: the Modules of the tree of commands, whose summaries a list shows. */
export function modulesCommand(moduleDirs: ModuleDirs, branches: () => readonly ModuleCommands[] = () => [], registry: ReadonlyMap<string, ModuleDefinition> = new Map()): Command {
	return {
		name: 'modules',
		audience: 'person',
		summary: 'The Modules: what each does, and what turns it on here',
		usage: '[<name>] [--json]',
		about: 'With a name: that Module alone, with its folder and its long description.',
		old: [{ name: 'module list' }],
		async run(args, io) {
			const { values, positionals } = parseCommandArgs(args, jsonOption, true);
			const [name, ...more] = positionals;
			if (more.length) throw new UsageError('give one Module, or none for all of them');
			const dirs = moduleDirs(io.env);
			const project = loadProject(io.cwd);
			const settings = loadSettings(io.env);
			const setupOf = setupIn(registry, settings);
			const catalog = moduleCatalog(dirs, settings, project);
			const isMeant = (module: { name: string }) => name === undefined || module.name === name;
			const entries = catalog.modules.filter(isMeant);
			const shown = shownModules(catalog.modules, branches(), setupOf).filter(isMeant);
			if (name !== undefined && !(values.json ? entries : shown).length) throw new KalfaError(`no Module '${name}' in the Module folders\nAll of them: kalfa setup modules`);
			if (values.json) {
				printJson(io, { modules: entries.map((entry) => moduleJson(entry, setupOf(entry.name))), unknown: catalog.unknown, problems: catalog.problems });
				return 0;
			}
			if (name === undefined) printModules(io, shown, project);
			else printModule(io, shown[0]!, dirs, project);
			if (catalog.notice) io.err(`kalfa: ${catalog.notice}`);
			for (const problem of catalog.problems) io.err(`kalfa: ${problem}`);
			return 0;
		},
	};
}
