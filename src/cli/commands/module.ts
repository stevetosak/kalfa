// `kalfa setup modules`: the Modules this machine can turn on, a line for each,
// with what turns it on here. With a name it shows that Module alone: its
// folder and its long description too.
import { KalfaError } from '../../core/errors.ts';
import { moduleCatalog, type ModuleEntry } from '../../core/module-catalog.ts';
import { type ModuleDirs, moduleDirOrigin } from '../../core/module-dirs.ts';
import type { ModuleSwitch } from '../../core/modules.ts';
import { loadProject, type Project, PROJECT_FILE } from '../../core/project.ts';
import { loadSettings, settingsPath } from '../../core/settings.ts';
import { type Command, type ModuleCommands, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { jsonOption, moduleJson, printJson } from '../json.ts';
import { type Item, printDetail, printList, say } from '../output.ts';

const SWITCH_LABELS: Record<ModuleSwitch, string> = { core: 'core', machine: 'machine settings', project: PROJECT_FILE };

/** A Module as a person sees it: one of a Module folder, or a part of kalfa itself that has none, such as setup. */
interface Shown {
	name: string;
	summary: string;
	/** What turns it on here; empty when it is off. */
	on: readonly ModuleSwitch[];
	entry?: ModuleEntry;
}

const isCore = ({ on }: Shown): boolean => on.includes('core');

/** The core Modules first, as in the help, then those that are on, then the others. */
const rankOf = (module: Shown): number => (isCore(module) ? 0 : module.on.length ? 1 : 2);

function shownModules(entries: readonly ModuleEntry[], branches: readonly ModuleCommands[]): Shown[] {
	const branchOf = (name: string) => branches.find((branch) => branch.name === name);
	const place = (name: string) => branches.findIndex((branch) => branch.name === name) >>> 0;
	const own = branches.filter(({ core, name }) => core && !entries.some((entry) => entry.name === name)).map(({ name, summary }): Shown => ({ name, summary, on: ['core'] }));
	const all = [...own, ...entries.map((entry): Shown => ({ name: entry.name, summary: branchOf(entry.name)?.summary ?? entry.summary ?? '', on: entry.on, entry }))];
	return all.sort((a, b) => rankOf(a) - rankOf(b) || place(a.name) - place(b.name) || a.name.localeCompare(b.name));
}

const turnedOnBy = ({ on }: Shown): string => on.map((each) => SWITCH_LABELS[each]).join(', ');

const stateOf = ({ entry, on }: Shown): string => (entry?.problem ? 'problem' : on.length ? 'on' : 'off');

const itemOf = (module: Shown): Item => ({ state: stateOf(module), id: module.name, facts: [turnedOnBy(module)], text: module.entry?.problem ?? module.summary });

/** How a Module is turned on, for the place the command runs in. */
function howToTurnOn(project: Project | undefined, env: NodeJS.ProcessEnv): string {
	if (!project) return `Turn one on in every repository: add it to modules: in ${settingsPath(env)}`;
	if (!project.file) return `Turn one on here: kalfa setup init --module <name>, since this repository has no ${PROJECT_FILE}`;
	return `Turn one on here: add it to modules: in ${PROJECT_FILE}, then kalfa setup build`;
}

function printModules(io: Io, modules: readonly Shown[], project: Project | undefined): void {
	const count = (state: string) => modules.filter((module) => stateOf(module) === state).length;
	const counts = [`${count('on')} on`, `${count('off')} off`, ...(count('problem') ? [`${count('problem')} with a problem`] : [])];
	printList(io, { title: ['Modules', counts.join(', ')], groups: [{ items: modules.map(itemOf) }], after: [howToTurnOn(project, io.env)] });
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
		],
	});
	if (entry?.description) say(io, '', entry.description.replace(/\s+/g, ' '));
	if (!module.on.length) say(io, '', howToTurnOn(project, io.env));
}

/** `branches`: the Modules of the tree of commands, whose summaries a list shows. */
export function modulesCommand(moduleDirs: ModuleDirs, branches: () => readonly ModuleCommands[] = () => []): Command {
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
			const catalog = moduleCatalog(dirs, loadSettings(io.env), project);
			const isMeant = (module: { name: string }) => name === undefined || module.name === name;
			const entries = catalog.modules.filter(isMeant);
			const shown = shownModules(catalog.modules, branches()).filter(isMeant);
			if (name !== undefined && !(values.json ? entries : shown).length) throw new KalfaError(`no Module '${name}' in the Module folders\nAll of them: kalfa setup modules`);
			if (values.json) {
				printJson(io, { modules: entries.map(moduleJson), problems: catalog.problems });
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
