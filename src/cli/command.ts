// What a command of kalfa is (ADR 0007): its name, who it is for, one line on
// what it does, how it is called and what it runs. Commands that share a word
// stand in a group, and the groups and commands of a Module are its branch of
// the tree (tree.ts).
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { KalfaError } from '../core/errors.ts';
import type { Io } from './io.ts';

/** Runs with the arguments after the command's name, and returns the exit code. */
export type Run = (args: string[], io: Io) => Promise<number>;

/** Who runs a command. It decides what the help shows, never what may run. */
export type Audience = 'person' | 'agent' | 'program';

/** A name that a command had before; `run` where its arguments were others then. */
export interface OldName {
	name: string;
	run?: Run;
}

export interface Command {
	name: string;
	audience: Audience;
	/** At most 60 characters. */
	summary: string;
	/** What follows the name, one string for each way to call it. */
	usage: string | readonly string[];
	/** What its help says besides the summary, such as what comes on stdin. */
	about?: string;
	/** The options that their names do not explain, each with what it does. */
	options?: readonly (readonly [name: string, text: string])[];
	/** Its old names, each whole and without `kalfa`. */
	old?: readonly OldName[];
	/** It runs with its Module off too. */
	runsOff?: true;
	/** It sends by itself what it wrote to the Shared home. */
	sends?: true;
	run: Run;
}

/** Commands that share a word, such as `task` in `kalfa planner task list`. */
export interface CommandGroup {
	name: string;
	commands: readonly (Command | CommandGroup)[];
	/** The word that was in the place of this group's words: each command had its old name behind it. */
	old?: string;
	/** Names that are gone, each with what to know: an older instruction may still have one. */
	gone?: Readonly<Record<string, string>>;
	/** Runs the command that the first of the arguments name. */
	run: Run;
}

/** A Module's branch of the tree. */
export interface ModuleCommands extends CommandGroup {
	/** At most 80 characters. */
	summary: string;
	/** Always on: a core Module (`kind: core` in its `module.yaml`), or a part of kalfa itself that has no Module folder. */
	core?: boolean;
}

/** A wrong command line; the CLI exits 2 and prints the usage. */
export class UsageError extends KalfaError {
	override name = 'UsageError';
}

export const isGroup = (node: Command | CommandGroup): node is CommandGroup => 'commands' in node;

/** What stands under `word` in a group; a name that is gone is refused with its reason. */
export function childOf(group: CommandGroup, word: string): Command | CommandGroup | undefined {
	if (group.gone && Object.hasOwn(group.gone, word)) throw new UsageError(group.gone[word]!);
	return group.commands.find(({ name }) => name === word);
}

export function commandGroup(group: Omit<ModuleCommands, 'run'>): ModuleCommands;
export function commandGroup(group: Omit<CommandGroup, 'run'>): CommandGroup;
export function commandGroup(group: Omit<CommandGroup, 'run'>): CommandGroup {
	const all: CommandGroup = {
		...group,
		async run(args, io) {
			const [word, ...rest] = args;
			if (!word) throw new UsageError('give a subcommand');
			const child = childOf(all, word);
			if (!child) throw new UsageError(`unknown subcommand '${word}'`);
			return child.run(rest, io);
		},
	};
	return all;
}

type Options = NonNullable<ParseArgsConfig['options']>;

/** The value of an option that takes one of `choices`. */
export function choiceOf<T extends string>(option: string, value: string | undefined, choices: readonly T[]): T | undefined {
	if (value === undefined) return undefined;
	const choice = choices.find((c) => c === value);
	if (!choice) throw new UsageError(`--${option} is ${choices.slice(0, -1).join(', ')} or ${choices.at(-1)}, not '${value}'`);
	return choice;
}

/** `parseArgs` in strict mode, with its errors turned into a UsageError. */
export function parseCommandArgs<O extends Options>(args: string[], options: O, allowPositionals = false) {
	try {
		return parseArgs({ args, options, strict: true, allowPositionals });
	} catch (error) {
		throw new UsageError((error as Error).message);
	}
}
