import { moduleFolders } from '../core/module-source.ts';
import { type MachineStep, machineStepOf } from '../core/machine-step.ts';
import type { ModuleDefinition } from '../core/modules.ts';
import type { Adapter } from '../adapters/adapter.ts';
import type { Command } from '../cli/command.ts';
import { docsCommand } from '../../modules/docs/command.ts';
import { docsModule } from '../../modules/docs/handlers.ts';
import { guardrailsCommand } from '../../modules/guardrails/command.ts';
import { gitHooksStep } from '../../modules/guardrails/git-hooks.ts';
import { guardrailsModule } from '../../modules/guardrails/handlers.ts';
import { boardCommand, herdrCommand, spaceCommand } from '../../modules/herdr/command.ts';
import { herdrModule } from '../../modules/herdr/handlers.ts';
import { keyBindingStep } from '../../modules/herdr/key-binding.ts';
import { herdrPluginStep } from '../../modules/herdr/plugin.ts';
import { memoryCommand } from '../../modules/memory/command.ts';
import { memoryModule } from '../../modules/memory/handlers.ts';
import { meterCommand } from '../../modules/meter/command.ts';
import { meterModule } from '../../modules/meter/handlers.ts';
import { deferCommand } from '../../modules/planner/command.ts';
import { plannerModule } from '../../modules/planner/handlers.ts';
import { orchestratorCommand, requestCommand, workerCommand } from '../../modules/requests/command.ts';
import { requestsModule } from '../../modules/requests/handlers.ts';
import { nameThreadSessions } from '../../modules/requests/name-sessions.ts';
import { threadsToShare } from '../../modules/requests/share.ts';
import { followWrite } from '../../modules/sync/apart.ts';
import { syncModule } from '../../modules/sync/handlers.ts';
import { isSyncOn } from '../../modules/sync/settings.ts';
import type { HomeSyncOf } from '../core/home-sync.ts';
import { coreModule } from './core.ts';

/** The Modules this kalfa ships with handlers, by name; the Core is one of them. */
export const modules: ReadonlyMap<string, ModuleDefinition> = new Map([coreModule, plannerModule, docsModule, guardrailsModule, herdrModule, memoryModule, meterModule, requestsModule, syncModule].map((m) => [m.name, m]));

/** The Modules' own CLI commands, `kalfa <name> …` (the Module's name, or a verb of its own); each says whether it needs its Module on in the repository. */
export const moduleCommands: Record<string, (adapters: ReadonlyMap<string, Adapter>) => Command> = {
	docs: () => docsCommand(),
	guardrails: () => guardrailsCommand(),
	herdr: (adapters) => herdrCommand(adapters),
	board: (adapters) => boardCommand(adapters),
	space: (adapters) => spaceCommand(adapters),
	memory: () => memoryCommand(),
	meter: (adapters) => meterCommand(adapters),
	defer: () => deferCommand(),
	request: (adapters) => requestCommand(adapters),
	worker: (adapters) => workerCommand(adapters),
	orchestrator: () => orchestratorCommand(),
};

/** What the requests Module moves along when a project is shared (`kalfa sync add`, `kalfa sync init`). */
export { threadsToShare };

/** What the requests Module changes when the Task Records of a repository move into the Memory home (`kalfa task migrate`). */
export { nameThreadSessions };

/** The sync Module's commands, loaded when one of them runs: they need the secret scanner, which no hook does. */
export const loadSyncCommands = async () => (await import('../../modules/sync/command.ts')).syncCommands;
/** Of its own, since booster asks it often and it needs no scanner. */
export const loadMachines = async () => (await import('../../modules/sync/machines-command.ts')).machines;
export const loadAway = async () => (await import('../../modules/sync/away.ts')).away;
export const loadPickup = async () => (await import('../../modules/sync/pickup.ts')).pickup;

/** The sync of a machine that has one, for its session starts and `kalfa doctor`; loaded only there, for the same reason. */
export const loadHomeSync: HomeSyncOf = async (env, settings) => (isSyncOn(settings) ? (await import('../../modules/sync/view.ts')).homeSync(env) : undefined);

/** What has to follow a command that wrote to a home. */
export { followWrite };

/** The Modules' own parts of `kalfa install` / `uninstall`, by Module name. */
export const machineSteps: ReadonlyMap<string, MachineStep> = new Map([
	['guardrails', gitHooksStep()],
	['herdr', machineStepOf(herdrPluginStep(), keyBindingStep())],
]);

/**
 * `registry` and every Module in the Module folders `dirs` that has no handlers: a
 * Module can be only skills, rules and approvals, and it is still a known name.
 */
export function withFolderModules(registry: ReadonlyMap<string, ModuleDefinition>, dirs: readonly string[]): ReadonlyMap<string, ModuleDefinition> {
	const all = new Map(registry);
	for (const name of moduleFolders(dirs)) if (!all.has(name)) all.set(name, { name, handlers: {} });
	return all;
}
