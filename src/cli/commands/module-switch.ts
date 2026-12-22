// `kalfa setup enable` / `disable`: turns a Module on or off for this machine,
// in the machine settings alone; a repository's `kalfa.yaml` stays the
// repository's. A default Module is on without its name in a list, so only its
// `off` is written. It names kalfa setup install and does not run it, since
// that writes the user settings of the harnesses. Both are the Operator's: an
// agent's shell is refused them (src/modules/operators-commands.ts).
import { currentNames, standIn } from '../../core/listed-modules.ts';
import { moduleCatalog, type ModuleEntry } from '../../core/module-catalog.ts';
import type { ModuleDirs } from '../../core/module-dirs.ts';
import { type ModuleDefinition, moduleSwitches } from '../../core/modules.ts';
import { loadProject, moduleName, PROJECT_FILE } from '../../core/project.ts';
import { loadSettings, type Settings, settingsPath } from '../../core/settings.ts';
import { editSettings, turnOff, turnOn } from '../../core/settings-edit.ts';
import { type Command, type ModuleCommands, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { jsonOption, type ModuleChangeJson, printJson } from '../json.ts';
import { say } from '../output.ts';
import { orRefusal, Refusal } from '../refusal.ts';
import { setupIn } from './module.ts';

type Action = ModuleChangeJson['action'];
type Branches = () => readonly ModuleCommands[];

const NEXT = 'kalfa setup install';
const ALL = 'All of them: kalfa setup modules';

/** Refuses what cannot be turned on or off. A name that only a list holds can still be taken out of it. */
function check(action: Action, name: string, entry: ModuleEntry | undefined, settings: Settings, branches: Branches): void {
	const isCore = entry?.kind === 'core' || (!entry && branches().some((branch) => branch.core && branch.name === name));
	if (isCore) throw new Refusal('core-module', `the core Module ${name} is always on, so no setting turns it on or off`);
	if (!entry && !(action === 'disable' && currentNames(settings.modules).includes(name))) throw new Refusal('unknown-module', `no Module '${name}' in the Module folders\n${ALL}`);
	if (action === 'enable' && entry?.problem) throw new Refusal('broken-module', `the Module ${name} cannot be turned on: ${entry.problem}`);
}

function change(action: Action, called: string, dryRun: boolean, io: Io, dirs: readonly string[], branches: Branches, registry: ReadonlyMap<string, ModuleDefinition>): ModuleChangeJson {
	const name = standIn(called);
	const project = loadProject(io.cwd);
	const settings = loadSettings(io.env);
	check(action, name, moduleCatalog(dirs, settings, project).modules.find((module) => module.name === name), settings, branches);

	const isOn = (switches: readonly string[]) => switches.includes('machine') || switches.includes('default');
	const before = moduleSwitches(name, project, settings);
	const changes = isOn(before) !== (action === 'enable');
	const after = changes ? editSettings(io.env, (file) => (action === 'enable' ? turnOn(file, name) : turnOff(file, name)), { dryRun }) : settings;
	const on = moduleSwitches(name, project, after);
	const setup = action === 'enable' ? setupIn(registry, after)(name) : undefined;
	const notes = [
		...(called === name ? [] : [`${called} is now ${name}`]),
		...(changes ? [] : [`${name} is ${action === 'enable' ? 'on' : 'off'} already on this machine`]),
		...(action === 'disable' && on.includes('project') ? [`${PROJECT_FILE} of this repository still turns ${name} on here`] : []),
		...(setup && !setup.done ? [`${name} is not set up, so it does nothing yet: ${setup.command}`] : []),
	];
	return { action, module: name, changes, written: changes && !dryRun, settings: settingsPath(io.env), on, notes, ...(changes && { next: NEXT }) };
}

function print(io: Io, { action, module, changes, written, settings, notes, next }: ModuleChangeJson): void {
	const what = `${module} ${action === 'enable' ? 'on' : 'off'} for this machine in ${settings}`;
	if (changes) say(io, written ? `Turned ${what}` : `Would turn ${what}`);
	say(io, ...notes.map((note) => `note: ${note}`), ...(written && next ? [`next: ${next}`] : []), ...(changes && !written ? ['dry run: nothing was written'] : []));
}

function switchCommand(action: Action, moduleDirs: ModuleDirs, branches: Branches, registry: ReadonlyMap<string, ModuleDefinition>): Command {
	return {
		name: action,
		audience: 'person',
		summary: `Turn a Module ${action === 'enable' ? 'on' : 'off'} for this machine`,
		usage: '<module> [--dry-run] [--json]',
		about: `Yours alone: an agent is refused it. It changes the machine settings and no ${PROJECT_FILE}; ${NEXT} has to follow.`,
		options: [['--dry-run', 'shows the change and writes nothing']],
		async run(args, io) {
			const { values, positionals } = parseCommandArgs(args, { ...jsonOption, 'dry-run': { type: 'boolean' } }, true);
			const [name, ...more] = positionals;
			if (!name || more.length) throw new UsageError('give the name of one Module');
			if (!moduleName.safeParse(name).success) throw new UsageError('a Module name is lower-case letters, digits and dashes');
			const done = orRefusal(io, action, values.json, () => change(action, name, values['dry-run'] ?? false, io, moduleDirs(io.env), branches, registry));
			if (values.json) printJson(io, { ...done });
			else print(io, done);
			return 0;
		},
	};
}

export const enableCommand = (moduleDirs: ModuleDirs, branches: Branches, registry: ReadonlyMap<string, ModuleDefinition>): Command => switchCommand('enable', moduleDirs, branches, registry);
export const disableCommand = (moduleDirs: ModuleDirs, branches: Branches, registry: ReadonlyMap<string, ModuleDefinition>): Command => switchCommand('disable', moduleDirs, branches, registry);
