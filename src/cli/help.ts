// The help of kalfa, of a Module and of a command (ADR 0007). It shows the
// commands of a person; `--agent`, or an agent's shell, shows those of agents
// and programs too.
import { type Command, type CommandGroup, type ModuleCommands } from './command.ts';
import type { Io } from './io.ts';
import { type Fact, type Item, printFacts, printHeading, printItems, printTitle, say } from './output.ts';
import { type CommandTree, entriesBelow, type Entry } from './tree.ts';

export interface HelpView {
	/** The commands of agents and programs too. */
	all: boolean;
	/** Whether a Module is on here; `undefined` when the settings cannot be read. */
	isOn: (module: ModuleCommands) => boolean | undefined;
}

type Row = readonly [name: string, text: string];

const itemsOf = (rows: readonly Row[], indent = ''): Item[] => rows.map(([name, text]) => ({ id: `${indent}${name}`, text }));

/** `beside`: the rows of every part whose columns stand under each other. */
function printPart(io: Io, title: string, rows: readonly Row[], beside = rows): void {
	if (!rows.length) return;
	printHeading(io, title);
	printItems(io, itemsOf(rows, '  '), itemsOf(beside, '  '));
}

/** The last lines: where to read on, with the way to the commands that the view leaves out. */
function printEnd(io: Io, view: HelpView, rows: readonly Row[], flag: Row): void {
	say(io, '');
	printItems(io, itemsOf(view.all ? rows : [...rows, flag]));
}

const ALSO = 'also what agents and programs run';

/** Whom a command is for, where the help shows all of them. */
const audienceOf = (command: Command, view: HelpView): string => (view.all && command.audience !== 'person' ? ` (${command.audience})` : '');

const shown = (entries: readonly Entry[], view: HelpView): Entry[] => entries.filter(({ command }) => view.all || command.audience === 'person');

const rowsOf = (entries: readonly Entry[], view: HelpView): Row[] => shown(entries, view).map(({ name, command }) => [name, `${command.summary}${audienceOf(command, view)}`]);

/** `kalfa --help`: the Modules, by whether they are on here. */
export function printKalfaHelp(io: Io, tree: CommandTree, version: string, view: HelpView): void {
	const rows = (modules: readonly ModuleCommands[]): Row[] => modules.map(({ name, summary }) => [name, summary]);
	const optional = tree.modules.filter(({ core }) => !core);
	const printModules = (title: string, modules: readonly ModuleCommands[]) => printPart(io, title, rows(modules), rows(tree.modules));
	const state = (wanted: boolean | undefined) => optional.filter((module) => view.isOn(module) === wanted);
	const apart = tree.apart.flatMap((node) => ('commands' in node ? entriesBelow(tree, node.name) : [{ name: node.name, command: node, old: [] }]));
	printTitle(io, `kalfa ${version} · workflow and tools for coding agents`);
	say(io, '', 'Usage: kalfa <module> <command> [options]');
	printModules('Always on', tree.modules.filter(({ core }) => core));
	printModules('On here', state(true));
	printModules('Off here', state(false));
	printModules('On or off, which the settings do not say: they cannot be read (kalfa setup doctor)', state(undefined));
	printPart(io, 'Without a Module for now', rowsOf(apart, view));
	printEnd(io, view, [['kalfa <module> --help', 'the commands of a Module']], ['kalfa --help --agent', ALSO]);
}

/** `kalfa <module> --help`, and the same for a group in it. */
export function printGroupHelp(io: Io, tree: CommandTree, name: string, group: CommandGroup | ModuleCommands, module: ModuleCommands | undefined, view: HelpView): void {
	const rows = rowsOf(entriesBelow(tree, name), view);
	printTitle(io, `kalfa ${name}${'summary' in group ? ` · ${group.summary}` : ''}`);
	say(io, '');
	if (module && !module.core && view.isOn(module) === false) say(io, ...turnOn(module.name), '');
	if (rows.length) printItems(io, itemsOf(rows, '  '));
	else say(io, 'No command here is for a person.');
	printEnd(io, view, [['kalfa <module> <command> --help', 'how to use one']], [`kalfa ${name} --help --agent`, ALSO]);
}

/** Each way to call a command. */
const waysOf = ({ name, command: { usage } }: Entry): string[] => (typeof usage === 'string' ? [usage] : usage).map((way) => `kalfa ${name}${way ? ` ${way}` : ''}`);

/** The ways to call a command, under an error of a wrong one. */
export const usageLines = (entry: Entry): string[] => waysOf(entry).map((way, i) => `${i ? '       ' : 'Usage: '}${way}`);

export function printCommandHelp(io: Io, entry: Entry): void {
	const { about, options = [], summary } = entry.command;
	printTitle(io, `kalfa ${entry.name} · ${summary}`);
	say(io, '');
	printFacts(io, [['Usage:', waysOf(entry)]]);
	if (about) say(io, '', about);
	if (options.length) {
		say(io, '');
		printFacts(io, options.map(([name, text]): Fact => [`  ${name}`, text]));
	}
}

/** What to say of a Module that is off here, and how it goes on. */
export const turnOn = (module: string): string[] => [`the Module ${module} is off here`, `Turn it on: kalfa setup enable ${module} for this machine, or add ${module} to modules: in kalfa.yaml`];
