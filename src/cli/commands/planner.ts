// The branch of the core Module planner (ADR 0006, ADR 0007): the Tasks, the
// Sections, the Plans and the Recap of a repository, and the Notes.
import type { Adapter } from '../../adapters/adapter.ts';
import type { HomeSyncOf } from '../../core/home-sync.ts';
import type { ModuleDefinition } from '../../core/modules.ts';
import type { NameThreadSessions } from '../../core/task-migration.ts';
import { commandGroup, type ModuleCommands } from '../command.ts';
import { noteCommand } from './note.ts';
import { planCommand } from './plan.ts';
import { recapCommand } from './recap.ts';
import { sectionCommand, taskCommand } from './task.ts';

const PLANNER = 'planner';

export function plannerCommands(adapters: ReadonlyMap<string, Adapter>, registry: ReadonlyMap<string, ModuleDefinition>, nameThreads: NameThreadSessions, homeSyncOf: HomeSyncOf): ModuleCommands {
	return commandGroup({
		name: PLANNER,
		core: registry.get(PLANNER)?.kind === 'core',
		summary: 'Tasks, Plans, and where the work stands',
		commands: [recapCommand, taskCommand(adapters, registry, nameThreads, homeSyncOf), planCommand, sectionCommand(adapters, registry, homeSyncOf), noteCommand],
	});
}
