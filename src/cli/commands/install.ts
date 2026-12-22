// `kalfa setup install` / `uninstall`: kalfa's hooks, the status-tap and the machine
// Modules' approvals in the user settings of every harness whose Adapter has
// them, and the Personal layer's rules (its Rule pack) as files where a
// harness loads them. The hooks and the tap run the built files of the kalfa that installs
// them, with the Node it ran on where a hook's PATH has none (core/hook-node.ts),
// so run `kalfa setup install` again after the package or Node moves. A Module can
// have its own part on the machine (a MachineStep, such as the herdr Module's
// Herdr plugin); it runs after the settings, and install.yaml records it so
// uninstall, or an install with the Module off, undoes only what install did.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { quote } from 'shell-quote';
import type { Adapter } from '../../adapters/adapter.ts';
import { planApprovals } from '../../core/approvals.ts';
import { KalfaError } from '../../core/errors.ts';
import { forgetHookNode, recordHookNode } from '../../core/hook-node.ts';
import { applyUser, type InstallState, NOTHING, readInstallState, type UserWants, writeInstallState } from '../../core/install.ts';
import type { MachineStep } from '../../core/machine-step.ts';
import { machineCacheDir } from '../../core/machine-paths.ts';
import type { ModuleDirs } from '../../core/module-dirs.ts';
import { listNotice, machineList } from '../../core/listed-modules.ts';
import { coreIn, loadModuleSource, machineModulesOn } from '../../core/module-source.ts';
import { planUserRules } from '../../core/rules/user-files.ts';
import { loadSettings } from '../../core/settings.ts';
import { type Command, parseCommandArgs } from '../command.ts';
import type { Io } from '../io.ts';
import { say } from '../output.ts';

function home(env: NodeJS.ProcessEnv): string {
	if (!env.HOME) throw new KalfaError('HOME is not set');
	return env.HOME;
}

function built(path: string): string {
	if (!existsSync(path)) throw new KalfaError(`${path} does not exist; run npm run build`);
	return path;
}

/** What `kalfa setup install` wants in each harness's user settings; `kalfa setup doctor` compares the settings with it. */
export function installWants(env: NodeJS.ProcessEnv, moduleDirs: ModuleDirs, packageRoot: string, steps: ReadonlyMap<string, MachineStep> = new Map()): (adapter: Adapter) => UserWants {
	const settings = loadSettings(env);
	const dirs = moduleDirs(env);
	const sources = machineModulesOn(dirs, settings).map((name) => loadModuleSource(dirs, name));
	const shim = quote([built(join(packageRoot, 'dist', 'kalfa-hook'))]);
	const agentEnv = Object.assign(
		{},
		...sources.map((source) => steps.get(source.name)?.agentEnv?.({ env, moduleDir: source.dir, dryRun: true }) ?? {}),
	) as Record<string, string>;
	return (adapter) => ({
		...userRules(env, adapter),
		hook: (event) => `${shim} ${adapter.name} ${event}`,
		tap: quote([built(join(packageRoot, 'dist', 'adapters', adapter.name, 'status-tap'))]),
		approvals: planApprovals(sources, adapter.user!.approvals),
		ownedSettings: true,
		agentEnv,
	});
}

/** The Personal layer's Instruction files where the harness loads files of instructions; a broken file in the Rule pack stops the install. */
function userRules(env: NodeJS.ProcessEnv, adapter: Adapter): Pick<UserWants, 'rules'> {
	const layout = adapter.user?.rules;
	if (!layout || !adapter.capabilities.has('instruction-file')) return {};
	const { problems, ...rules } = planUserRules(env, { layout, capabilities: adapter.capabilities });
	if (problems.length) throw new KalfaError(`the Personal layer's Rule pack: ${problems.join('; ')} (fix the file by hand, then try again)`);
	return { rules };
}

/** The changes `kalfa setup install` would make in each harness's user settings, without writing them. */
export function pendingInstall(adapters: ReadonlyMap<string, Adapter>, env: NodeJS.ProcessEnv, wants: (adapter: Adapter) => UserWants): Array<{ harness: string; changes: string[] }> {
	const state = readInstallState(env);
	return [...adapters.values()]
		.filter((adapter) => adapter.user)
		.map((adapter) => {
			const result = applyUser(home(env), adapter.user!, wants(adapter), state.harnesses[adapter.name], { dryRun: true });
			return { harness: adapter.name, changes: result.changed ? result.report : [] };
		});
}

/** The Modules' own steps, and the Modules whose step install wants. */
interface MachineWants {
	steps: ReadonlyMap<string, MachineStep>;
	moduleDirs: ModuleDirs;
	want: readonly string[];
}

/**
 * Installs the step of each Module in `want`, and undoes a step install ran
 * before whose Module is no longer wanted; `state.steps` follows. A step that
 * fails is reported, stays recorded, and the others still run; the exit code
 * says so.
 */
function applySteps(machine: MachineWants, state: InstallState, io: Io, dryRun: boolean): number {
	let code = 0;
	for (const [name, step] of machine.steps) {
		const install = machine.want.includes(name);
		if (!install && !state.steps.includes(name)) continue;
		say(io, `${name} Module:`);
		const recorded = new Set(state.steps).add(name);
		try {
			const context = { env: io.env, moduleDir: loadModuleSource(machine.moduleDirs(io.env), name).dir, dryRun };
			for (const line of install ? step.install(context) : step.uninstall(context)) say(io, `  ${line}`);
			if (!install) recorded.delete(name);
		} catch (error) {
			const { stderr, message } = error as { stderr?: string | Buffer; message?: string };
			io.err(`kalfa: the ${name} Module's step failed: ${String(stderr || message || error).trim()}`);
			code = 1;
		}
		state.steps = [...recorded];
	}
	return code;
}

/**
 * Runs `wants` for every harness with user settings: first as a dry run for
 * all of them, so a problem in one writes nothing anywhere, then for real.
 * The Modules' steps run after the settings.
 */
function run(adapters: ReadonlyMap<string, Adapter>, io: Io, wants: (adapter: Adapter) => UserWants, machine: MachineWants, dryRun: boolean, remove: boolean): number {
	const state = readInstallState(io.env);
	const users = [...adapters.values()].filter((adapter) => adapter.user);
	for (const adapter of users) applyUser(home(io.env), adapter.user!, wants(adapter), state.harnesses[adapter.name], { dryRun: true });
	for (const adapter of users) {
		const result = applyUser(home(io.env), adapter.user!, wants(adapter), state.harnesses[adapter.name], { dryRun });
		say(io, `${adapter.name}: ${result.path}`);
		for (const line of result.report) say(io, `  ${line}`);
		if (remove) delete state.harnesses[adapter.name];
		else state.harnesses[adapter.name] = result.owned;
	}
	if (!users.length) say(io, 'no harness has user settings kalfa can write');
	for (const line of remove ? forgetHookNode(io.env, dryRun) : recordHookNode(io.env, dryRun)) say(io, line);
	const code = applySteps(machine, state, io, dryRun);
	if (dryRun) say(io, 'dry run: nothing was written');
	else writeInstallState(io.env, state);
	return code;
}

export function installCommand(adapters: ReadonlyMap<string, Adapter>, moduleDirs: ModuleDirs, packageRoot: () => string, steps: ReadonlyMap<string, MachineStep> = new Map()): Command {
	return {
		name: 'install',
		audience: 'person',
		summary: 'Put kalfa into the user settings of the harnesses',
		usage: '[--dry-run]',
		about: "It writes the hooks, the status-line tap, the approvals of the machine's Modules, the rules of the Personal layer and the settings that kalfa owns, then runs the own steps of those Modules.",
		options: [['--dry-run', 'shows the changes and writes nothing']],
		old: [{ name: 'install' }],
		async run(args, io) {
			const { values } = parseCommandArgs(args, { 'dry-run': { type: 'boolean' } });
			const dryRun = values['dry-run'] ?? false;
			const settings = loadSettings(io.env);
			const dirs = moduleDirs(io.env);
			const machine = { steps, moduleDirs, want: machineModulesOn(dirs, settings) };
			const notice = listNotice([machineList(settings)], coreIn(dirs));
			if (notice) io.err(`kalfa: ${notice}`);
			return run(adapters, io, installWants(io.env, moduleDirs, packageRoot(), steps), machine, dryRun, false);
		},
	};
}

export function uninstallCommand(adapters: ReadonlyMap<string, Adapter>, moduleDirs: ModuleDirs, steps: ReadonlyMap<string, MachineStep> = new Map()): Command {
	return {
		name: 'uninstall',
		audience: 'person',
		summary: 'Take out what kalfa setup install wrote',
		usage: '[--dry-run]',
		about: "It also takes out what the Modules' own steps set up, and kalfa's cache. Your own entries stay.",
		options: [['--dry-run', 'shows the changes and writes nothing']],
		old: [{ name: 'uninstall' }],
		async run(args, io) {
			const { values } = parseCommandArgs(args, { 'dry-run': { type: 'boolean' } });
			const dryRun = values['dry-run'] ?? false;
			const code = run(adapters, io, () => NOTHING, { steps, moduleDirs, want: [] }, dryRun, true);
			// The cache folder holds what is written again on use (event table, usage limits, pinned skills) and the memory shadow log, a trial that ends with kalfa.
			const cache = machineCacheDir(io.env);
			if (existsSync(cache)) {
				say(io, `remove ${cache} (kalfa's cache)`);
				if (!dryRun) rmSync(cache, { recursive: true, force: true });
			}
			return code;
		},
	};
}
