import { moduleFolders } from '../core/module-source.ts';
import { type MachineStep, machineStepOf } from '../core/machine-step.ts';
import type { ModuleDefinition } from '../core/modules.ts';
import type { Adapter } from '../adapters/adapter.ts';
import { adapters } from '../adapters/index.ts';
import type { CommandGroup, ModuleCommands } from '../cli/command.ts';
import { agentsCommands } from '../../modules/agents/command.ts';
import { agentsModule } from '../../modules/agents/handlers.ts';
import { nameThreadSessions } from '../../modules/agents/name-sessions.ts';
import { threadsToShare } from '../../modules/agents/share.ts';
import { docsCommand } from '../../modules/docs/command.ts';
import { docsModule } from '../../modules/docs/handlers.ts';
import { guardrailsCommand } from '../../modules/guardrails/command.ts';
import { gitHooksStep } from '../../modules/guardrails/git-hooks.ts';
import { guardrailsModule } from '../../modules/guardrails/handlers.ts';
import { herdrCommand } from '../../modules/herdr/command.ts';
import { herdrModule } from '../../modules/herdr/handlers.ts';
import { keyBindingStep } from '../../modules/herdr/key-binding.ts';
import { herdrPluginStep } from '../../modules/herdr/plugin.ts';
import { memoryCommand } from '../../modules/memory/command.ts';
import { memoryModule } from '../../modules/memory/handlers.ts';
import { meterCommand } from '../../modules/meter/command.ts';
import { meterModule } from '../../modules/meter/handlers.ts';
import { deferCommand } from '../../modules/planner/command.ts';
import { plannerModule } from '../../modules/planner/handlers.ts';
import { followWrite } from '../../modules/sync/apart.ts';
import { syncModule } from '../../modules/sync/handlers.ts';
import { isSyncOn } from '../../modules/sync/settings.ts';
import type { HomeSyncOf } from '../core/home-sync.ts';
import { coreModule } from './core.ts';

/** The Modules this kalfa ships with handlers, by name; the Core is one of them. */
export const modules: ReadonlyMap<string, ModuleDefinition> = new Map([coreModule, plannerModule, agentsModule, docsModule, guardrailsModule, herdrModule, memoryModule, meterModule, syncModule].map((m) => [m.name, m]));

/** The branch of each Module in the tree of commands, `kalfa <module> …`; the dispatcher runs its commands only where the Module is on. */
export const moduleCommands: readonly ((adapters: ReadonlyMap<string, Adapter>) => ModuleCommands)[] = [(harnesses) => agentsCommands(harnesses, loadHomeSync), () => memoryCommand(), (harnesses) => herdrCommand(harnesses, { homeSyncOf: loadHomeSync }), meterCommand, () => docsCommand(), () => guardrailsCommand()];

/** Commands that stand without a Module until `kalfa planner note` takes their place (ADR 0006). */
export const apartCommands: readonly CommandGroup[] = [deferCommand()];

/** What the agents Module moves along when a project is shared (`kalfa sync add`, `kalfa sync init`). */
export { threadsToShare };

/** What the agents Module changes when the Task Records of a repository move into the Memory home (`kalfa planner task migrate`). */
export { nameThreadSessions };

/** The sync Module's commands, loaded when one of them runs: they need the secret scanner, which no hook does. */
export const syncLoaders = {
	commands: async () => (await import('../../modules/sync/command.ts')).syncCommands,
	/** Of its own, since booster asks it often and it needs no scanner. */
	machines: async () => (await import('../../modules/sync/machines-command.ts')).machines,
	/** Of its own too: another program calls them every few minutes. */
	program: async () => await import('../../modules/sync/run-command.ts'),
	away: async () => (await import('../../modules/sync/away.ts')).away,
	pickup: async () => (await import('../../modules/sync/pickup.ts')).pickup,
};

/** The sync of a machine that has one, for its session starts, `kalfa setup doctor` and a command that names a Task which is not here; loaded only there, for the same reason. */
export const loadHomeSync: HomeSyncOf = async (env, settings) => (isSyncOn(settings) ? (await import('../../modules/sync/view.ts')).homeSync(env, [...adapters.values()]) : undefined);

/** What has to follow a command that wrote to a home. */
export { followWrite };

/** The Modules' own parts of `kalfa setup install` / `uninstall`, by Module name. */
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
