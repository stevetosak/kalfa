import { KalfaError } from '../core/errors.ts';
import { moduleDirs, moduleDirsOrOwn } from '../core/module-dirs.ts';
import { packageRoot } from '../core/package-root.ts';
import { type Command, UsageError } from './command.ts';
import { adapters } from '../adapters/index.ts';
import { followWrite, loadAway, loadHomeSync, loadMachines, loadPickup, loadSyncCommands, machineSteps, moduleCommands, modules, nameThreadSessions, threadsToShare, withFolderModules } from '../modules/index.ts';
import { agentCommand } from './commands/agent.ts';
import { buildCommand } from './commands/build.ts';
import { doctorCommand } from './commands/doctor.ts';
import { initCommand } from './commands/init.ts';
import { installCommand, uninstallCommand } from './commands/install.ts';
import { linkCommand, unlinkCommand } from './commands/link.ts';
import { moduleCommand } from './commands/module.ts';
import { hookCommand } from './commands/hook.ts';
import { notesCommand } from './commands/notes.ts';
import { planCommand } from './commands/plan.ts';
import { recapCommand } from './commands/recap.ts';
import { ruleCommand } from './commands/rule.ts';
import { awayCommand, pickupCommand, syncCommand } from './commands/sync.ts';
import { sectionCommand, taskCommand } from './commands/task.ts';
import type { Io } from './io.ts';
import { version } from './version.ts';

const registry = withFolderModules(modules, moduleDirsOrOwn(process.env));

/** Every command of kalfa, by name. */
export const commands: Readonly<Record<string, Command>> = {
	init: initCommand(adapters, moduleDirs),
	build: buildCommand(adapters, moduleDirs),
	module: moduleCommand(moduleDirs),
	doctor: doctorCommand(adapters, moduleDirs, () => packageRoot(), machineSteps, undefined, loadHomeSync),
	install: installCommand(adapters, moduleDirs, () => packageRoot(), machineSteps),
	uninstall: uninstallCommand(adapters, moduleDirs, machineSteps),
	link: linkCommand(() => packageRoot()),
	unlink: unlinkCommand(() => packageRoot()),
	hook: hookCommand(adapters, registry, loadHomeSync),
	task: taskCommand(adapters, registry, nameThreadSessions, loadHomeSync),
	section: sectionCommand(adapters, registry),
	plan: planCommand,
	recap: recapCommand,
	agent: agentCommand,
	rule: ruleCommand(adapters, moduleDirs),
	sync: syncCommand(adapters, threadsToShare, { loadCommands: loadSyncCommands, loadMachines }),
	away: awayCommand(adapters, threadsToShare, loadAway),
	pickup: pickupCommand(adapters, threadsToShare, loadPickup),
	notes: notesCommand,
	...Object.fromEntries(Object.entries(moduleCommands).map(([name, command]) => [name, command(adapters)])),
};

export { version };

/** The commands that send by themselves what they write to the Shared home. */
const SENDS: ReadonlySet<string> = new Set(['sync', 'away']);

function usage(): string {
	const width = Math.max(...Object.keys(commands).map((name) => name.length));
	const lines = Object.entries(commands).map(([name, command]) => `  ${name.padEnd(width)}  ${command.summary}`);
	return [`kalfa ${version}`, '', 'Usage: kalfa <command> [options]', '', 'Commands:', ...lines, '', 'kalfa <command> --help shows the usage of one command.'].join('\n');
}

/** Runs one kalfa command line and returns the exit code. */
export async function main(argv: string[], io: Io): Promise<number> {
	const [name, ...args] = argv;
	if (name === undefined) {
		io.err(usage());
		return 2;
	}
	if (name === 'help' || name === '--help' || name === '-h') {
		io.out(usage());
		return 0;
	}
	if (name === 'version' || name === '--version' || name === '-v') {
		io.out(version);
		return 0;
	}
	const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
	if (!command) {
		io.err(`kalfa: unknown command '${name}'\n\n${usage()}`);
		return 2;
	}
	if (args.includes('--help') || args.includes('-h')) {
		io.out(`${command.summary}\n\nUsage: ${command.usage}`);
		return 0;
	}
	try {
		return await command.run(args, io);
	} catch (error) {
		if (error instanceof UsageError) {
			io.err(`kalfa ${name}: ${error.message}\n\nUsage: ${command.usage}`);
			return 2;
		}
		if (error instanceof KalfaError) {
			io.err(`kalfa ${name}: ${error.message}`);
			return 1;
		}
		throw error;
	} finally {
		if (!SENDS.has(name)) followWrite(io.env);
	}
}
// scratch
