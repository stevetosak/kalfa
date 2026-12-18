import { KalfaError } from '../core/errors.ts';
import { isModuleOn } from '../core/modules.ts';
import { countOldName } from '../core/old-names.ts';
import { loadProject } from '../core/project.ts';
import { loadSettings } from '../core/settings.ts';
import { adapters } from '../adapters/index.ts';
import { followWrite } from '../modules/index.ts';
import { type ModuleCommands, UsageError } from './command.ts';
import { commands } from './commands/index.ts';
import { type HelpView, printCommandHelp, printGroupHelp, printKalfaHelp, turnOn, usageLines } from './help.ts';
import type { Io } from './io.ts';
import { entriesOnceBelow, find, type Found, nearest, onceAlone } from './tree.ts';
import { version } from './version.ts';

export { commands, version };

const HELP: ReadonlySet<string> = new Set(['--help', '-h']);
const ALL = '--agent';

const isOn = ({ name, core }: ModuleCommands, io: Io): boolean => core === true || isModuleOn(name, loadProject(io.cwd), loadSettings(io.env), io.env);

function helpView(args: readonly string[], io: Io): HelpView {
	return {
		all: args.includes(ALL) || [...adapters.values()].some((adapter) => adapter.detect(io.env)),
		isOn(module) {
			try {
				return isOn(module, io);
			} catch (error) {
				// The help is what a person reads when something is broken.
				if (error instanceof KalfaError) return undefined;
				throw error;
			}
		},
	};
}

const unknownLines = (argv: readonly string[], { word, within }: Extract<Found, { kind: 'none' }>): string[] => {
	const near = nearest(commands, argv);
	return [
		within ? `kalfa ${within}: there is no command '${word}'` : `kalfa: there is no Module '${word}'`,
		near.length ? `Did you mean: ${near.map((name) => `kalfa ${name}`).join(', ')}` : `See: kalfa ${within ? `${within} ` : ''}--help`,
	];
};

type Called = Extract<Found, { kind: 'command' }>;

/** The name in front of an error. An old name keeps its first word, which booster cuts off. */
const calledName = ({ entry, old }: Called): string => (old || !entry.module ? (old?.name ?? entry.name).split(' ')[0]! : entry.name);

async function runCommand(called: Called, io: Io): Promise<number> {
	const { entry, args, old } = called;
	const { command, module } = entry;
	try {
		if (module && !command.runsOff && !isOn(module, io)) throw new KalfaError(turnOn(module.name).join('\n'));
		return await (old?.run ?? command.run)(args, io);
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		const isUsage = error instanceof UsageError;
		io.err([`kalfa ${calledName(called)}: ${error.message}`, ...(isUsage ? usageLines(entry) : [])].join('\n'));
		return isUsage ? 2 : 1;
	} finally {
		if (!command.sends) followWrite(io.env);
	}
}

/** Says the new name where somebody reads it. It comes last, since booster takes the first line of stderr as the reason of a failure. */
function noteOldName({ entry, args, old }: Called, io: Io): void {
	if (old && entry.command.audience !== 'program' && !args.includes('--json')) io.err(`kalfa ${old.name} is now kalfa ${entry.name}`);
}

function findCalled(argv: readonly string[], asksHelp: boolean): Found {
	return (asksHelp ? undefined : onceAlone(commands, argv)) ?? find(commands, argv);
}

/** Runs one kalfa command line and returns the exit code. */
export async function main(argv: string[], io: Io): Promise<number> {
	const [first, ...rest] = argv;
	if (first === undefined) {
		// The help in the place of an answer is an error, so a pipe does not take it for one.
		printKalfaHelp({ ...io, out: io.err }, commands, version, helpView(argv, io));
		return 2;
	}
	if (first === 'version' || first === '--version' || first === '-v') {
		io.out(version);
		return 0;
	}
	const asksHelp = argv.some((arg) => HELP.has(arg));
	if (first === 'help' || HELP.has(first) || (first === ALL && asksHelp)) {
		printKalfaHelp(io, commands, version, helpView(argv, io));
		return 0;
	}

	let found: Found;
	try {
		found = findCalled(argv, asksHelp);
	} catch (error) {
		// A name that is gone says why.
		if (!(error instanceof UsageError)) throw error;
		io.err(`kalfa ${first}: ${error.message}`);
		return 2;
	}
	if (found.kind === 'group') {
		printGroupHelp(io, commands, found.name, found.group, found.module, helpView(argv, io));
		return 0;
	}
	if (found.kind === 'none') {
		// The first word of old names, such as `task`: the commands it had.
		const once = rest.length && !asksHelp ? [] : entriesOnceBelow(commands, first);
		if (found.within || !once.length) {
			io.err(unknownLines(argv, found).join('\n'));
			return 2;
		}
		const lines = once.map((entry) => `  kalfa ${entry.name}`).join('\n');
		(asksHelp ? io.out : io.err)(`kalfa ${first} is gone. Its commands now:\n${lines}`);
		return asksHelp ? 0 : 2;
	}
	if (asksHelp) {
		printCommandHelp(io, found.entry);
		return 0;
	}
	// Before the run, since an uninstall takes the count away with the rest of the cache.
	if (found.old) countOldName(io.env, found.old.name);
	const code = await runCommand(found, io);
	noteOldName(found, io);
	return code;
}
