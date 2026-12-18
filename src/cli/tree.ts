// The tree of commands (ADR 0007): a branch for each Module, and what a command
// line names in it, by the name of today or an old one.
import { type Command, type CommandGroup, childOf, isGroup, type ModuleCommands, type OldName } from './command.ts';

export interface CommandTree {
	modules: readonly ModuleCommands[];
	/** Commands that still stand without a Module: ADR 0006 replaces them with `kalfa planner note`. */
	apart: readonly (Command | CommandGroup)[];
}

/** A command in its place. */
export interface Entry {
	/** None for a command that stands without one. */
	module?: ModuleCommands;
	/** Its name in full, without `kalfa`. */
	name: string;
	command: Command;
	old: readonly OldName[];
}

export type Found =
	/** `old`: it was called by that name. */
	| { kind: 'command'; entry: Entry; args: string[]; old?: OldName }
	/** The words name a Module or a group, and no command in it. */
	| { kind: 'group'; name: string; group: CommandGroup; module?: ModuleCommands }
	/** No such name: `within` is the Module or group that has no `word`. */
	| { kind: 'none'; word: string; within?: string };

function entriesIn(node: Command | CommandGroup, above: string, module: ModuleCommands | undefined, oldAbove?: string): Entry[] {
	const name = above ? `${above} ${node.name}` : node.name;
	if (isGroup(node)) return node.commands.flatMap((child) => entriesIn(child, name, module, node.old));
	return [{ module, name, command: node, old: node.old ?? (oldAbove ? [{ name: `${oldAbove} ${node.name}` }] : []) }];
}

/** Every command, in the order of the tree. */
export const entriesOf = ({ modules, apart }: CommandTree): Entry[] => [...modules.flatMap((module) => entriesIn(module, '', module)), ...apart.flatMap((node) => entriesIn(node, '', undefined))];

/** The entries below a name in full, or with `name` as the first words of their old one. */
export const entriesBelow = (tree: CommandTree, name: string): Entry[] => entriesOf(tree).filter((entry) => entry.name.startsWith(`${name} `));
export const entriesOnceBelow = (tree: CommandTree, name: string): Entry[] => entriesOf(tree).filter(({ old }) => old.some((once) => once.name.startsWith(`${name} `)));

const isWord = (arg: string | undefined): arg is string => arg !== undefined && !arg.startsWith('-');

/** The command whose old name the first words of `argv` are, the longest one first. */
function byOldName(tree: CommandTree, argv: readonly string[]): Found | undefined {
	const entries = entriesOf(tree);
	for (const words of [2, 1]) {
		const name = argv.slice(0, words).join(' ');
		for (const entry of argv.length < words ? [] : entries) {
			const old = entry.old.find((once) => once.name === name);
			if (old) return { kind: 'command', entry, args: argv.slice(words), old };
		}
	}
	return undefined;
}

/** What the command line `argv`, which starts with a word, names. */
export function find(tree: CommandTree, argv: readonly string[]): Found {
	const [first = '', ...rest] = argv;
	const module = tree.modules.find(({ name }) => name === first);
	let node: Command | CommandGroup | undefined = module ?? tree.apart.find(({ name }) => name === first);
	if (!node) return byOldName(tree, argv) ?? { kind: 'none', word: first };
	let name = first;
	let args = rest;
	while (isGroup(node)) {
		const [word] = args;
		if (!isWord(word)) return { kind: 'group', name, group: node, module };
		const child: Command | CommandGroup | undefined = childOf(node, word);
		if (!child) return { kind: 'none', word, within: name };
		[node, name, args] = [child, `${name} ${word}`, args.slice(1)];
	}
	return { kind: 'command', entry: entriesOf(tree).find((entry) => entry.name === name)!, args };
}

/** `kalfa sync now` alone was a command, and is a Module now; `undefined` for every other one. */
export function onceAlone(tree: CommandTree, argv: readonly string[]): Found | undefined {
	return tree.modules.some(({ name }) => name === argv[0]) && !isWord(argv[1]) ? byOldName(tree, argv) : undefined;
}

/** How many letters to change, add or leave out between two texts. */
function distance(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
		row = next;
	}
	return row[b.length]!;
}

const MOST_NEAR = 3;

/** The names in full of the commands that `argv` most likely meant, the nearest first. */
export function nearest(tree: CommandTree, argv: readonly string[]): string[] {
	const end = argv.findIndex((arg) => !isWord(arg));
	const words = end < 0 ? argv : argv.slice(0, end);
	const far = (name: string): number => {
		const parts = name.split(' ');
		const typed = words.slice(0, parts.length);
		// A name that goes on after the typed words is a guess among several, so it comes after a whole one.
		const score = distance(typed.join(' '), parts.slice(0, typed.length).join(' ')) + (parts.length > typed.length ? 0.5 : 0);
		return score <= Math.ceil(typed.join('').length / 4) + 0.5 ? score : Number.POSITIVE_INFINITY;
	};
	return entriesOf(tree)
		.map(({ name, old, module }) => ({ name, score: Math.min(...[name, ...(module ? [name.slice(module.name.length + 1)] : []), ...old.map((once) => once.name)].map(far)) }))
		.filter(({ score }) => Number.isFinite(score))
		.sort((a, b) => a.score - b.score)
		.slice(0, MOST_NEAR)
		.map(({ name }) => name);
}
