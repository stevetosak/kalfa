// The help of kalfa, of a Module and of a command (ADR 0007). It shows the
// commands of a person; `--agent`, or an agent's shell, shows those of agents
// and programs too.
import { type Command, type CommandGroup, type ModuleCommands } from './command.ts';
import { type CommandTree, entriesBelow, type Entry } from './tree.ts';

export interface HelpView {
	/** The commands of agents and programs too. */
	all: boolean;
	/** Whether a Module is on here; `undefined` when the settings cannot be read. */
	isOn: (module: ModuleCommands) => boolean | undefined;
}

const columns = (rows: readonly (readonly [string, string])[]): string[] => {
	const width = Math.max(0, ...rows.map(([name]) => name.length));
	return rows.map(([name, text]) => `  ${name.padEnd(width)}   ${text}`);
};

const part = (title: string, rows: readonly (readonly [string, string])[]): string[] => (rows.length ? [title, ...columns(rows), ''] : []);

/** `lines` with the way to the commands that the view leaves out. */
const withFlag = (view: HelpView, rows: readonly (readonly [string, string])[], flag: readonly [string, string]): string => {
	const all = view.all ? rows : [...rows, flag];
	const width = Math.max(...all.map(([name]) => name.length));
	return all.map(([name, text]) => `${name.padEnd(width)}   ${text}`).join('\n');
};

const ALSO = 'also what agents and programs run';

/** Whom a command is for, where the help shows all of them. */
const audienceOf = (command: Command, view: HelpView): string => (view.all && command.audience !== 'person' ? ` (${command.audience})` : '');

const shown = (entries: readonly Entry[], view: HelpView): Entry[] => entries.filter(({ command }) => view.all || command.audience === 'person');

const rowsOf = (entries: readonly Entry[], view: HelpView) => shown(entries, view).map(({ name, command }) => [name, `${command.summary}${audienceOf(command, view)}`] as const);

/** `kalfa --help`: the Modules, by whether they are on here. */
export function kalfaHelp(tree: CommandTree, version: string, view: HelpView): string {
	const rows = (modules: readonly ModuleCommands[]) => modules.map(({ name, summary }) => [name, summary] as const);
	const optional = tree.modules.filter(({ core }) => !core);
	const state = (wanted: boolean | undefined) => rows(optional.filter((module) => view.isOn(module) === wanted));
	const apart = tree.apart.flatMap((node) => ('commands' in node ? entriesBelow(tree, node.name) : [{ name: node.name, command: node, old: [] }]));
	return [
		`kalfa ${version} · workflow and tools for coding agents`,
		'',
		'Usage: kalfa <module> <command> [options]',
		'',
		...part('Always on', rows(tree.modules.filter(({ core }) => core))),
		...part('On here', state(true)),
		...part('Off here', state(false)),
		...part('On or off, which the settings do not say: they cannot be read (kalfa setup doctor)', state(undefined)),
		...part('Without a Module for now', rowsOf(apart, view)),
		withFlag(view, [['kalfa <module> --help', 'the commands of a Module']], ['kalfa --help --agent', ALSO]),
	].join('\n');
}

/** `kalfa <module> --help`, and the same for a group in it. */
export function groupHelp(tree: CommandTree, name: string, group: CommandGroup | ModuleCommands, module: ModuleCommands | undefined, view: HelpView): string {
	const rows = rowsOf(entriesBelow(tree, name), view);
	return [
		`kalfa ${name}${'summary' in group ? ` · ${group.summary}` : ''}`,
		'',
		...(module && !module.core && view.isOn(module) === false ? [...turnOn(module.name), ''] : []),
		...(rows.length ? [...columns(rows), ''] : ['No command here is for a person.', '']),
		withFlag(view, [['kalfa <module> <command> --help', 'how to use one']], [`kalfa ${name} --help --agent`, ALSO]),
	].join('\n');
}

const asList = (usage: string | readonly string[]): readonly string[] => (typeof usage === 'string' ? [usage] : usage);

/** Each way to call a command. */
export const usageLines = ({ name, command }: Entry): string[] => asList(command.usage).map((usage, i) => `${i ? '       ' : 'Usage: '}kalfa ${name}${usage ? ` ${usage}` : ''}`);

export const commandHelp = (entry: Entry): string => [`kalfa ${entry.name} · ${entry.command.summary}`, '', ...usageLines(entry)].join('\n');

/** What to say of a Module that is off here, and how it goes on. */
export const turnOn = (module: string): string[] => [`the Module ${module} is off here`, `Turn it on: add ${module} to modules: in kalfa.yaml, or in the machine settings`];
