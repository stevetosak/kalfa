// The branch of the core Module setup (ADR 0007): kalfa itself on this machine
// and in a repository.
import type { Adapter } from '../../adapters/adapter.ts';
import type { HomeSyncOf } from '../../core/home-sync.ts';
import type { MachineStep } from '../../core/machine-step.ts';
import type { ModuleDirs } from '../../core/module-dirs.ts';
import type { ModuleDefinition } from '../../core/modules.ts';
import { packageRoot } from '../../core/package-root.ts';
import { commandGroup, type ModuleCommands } from '../command.ts';
import { buildCommand } from './build.ts';
import { doctorCommand } from './doctor.ts';
import { disableCommand, enableCommand } from './module-switch.ts';
import { hookCommand } from './hook.ts';
import { initCommand } from './init.ts';
import { installCommand, uninstallCommand } from './install.ts';
import { linkCommand, unlinkCommand } from './link.ts';
import { modulesCommand } from './module.ts';

const root = () => packageRoot();

export function setupCommands(adapters: ReadonlyMap<string, Adapter>, registry: ReadonlyMap<string, ModuleDefinition>, moduleDirs: ModuleDirs, steps: ReadonlyMap<string, MachineStep>, homeSyncOf: HomeSyncOf, branches: () => readonly ModuleCommands[]): ModuleCommands {
	return commandGroup({
		name: 'setup',
		core: true,
		summary: 'Install kalfa, turn Modules on, check this machine',
		commands: [
			initCommand(adapters, moduleDirs),
			buildCommand(adapters, moduleDirs),
			modulesCommand(moduleDirs, branches, registry),
			enableCommand(moduleDirs, branches, registry),
			disableCommand(moduleDirs, branches, registry),
			doctorCommand(adapters, moduleDirs, root, steps, undefined, homeSyncOf),
			installCommand(adapters, moduleDirs, root, steps),
			uninstallCommand(adapters, moduleDirs, steps),
			linkCommand(root),
			unlinkCommand(root),
			hookCommand(adapters, registry, homeSyncOf),
		],
	});
}
