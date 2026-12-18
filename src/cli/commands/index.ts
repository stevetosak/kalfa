// Every command of kalfa, as one tree: the core Modules' branches, then those
// the other Modules give (src/modules/index.ts).
import { adapters } from '../../adapters/index.ts';
import { moduleDirs, moduleDirsOrOwn } from '../../core/module-dirs.ts';
import { apartCommands, loadHomeSync, machineSteps, moduleCommands, modules, nameThreadSessions, syncLoaders, threadsToShare, withFolderModules } from '../../modules/index.ts';
import type { CommandTree } from '../tree.ts';
import { notesCommand } from './notes.ts';
import { plannerCommands } from './planner.ts';
import { ruleCommand } from './rule.ts';
import { setupCommands } from './setup.ts';
import { syncCommand } from './sync.ts';

const registry = withFolderModules(modules, moduleDirsOrOwn(process.env));

export const commands: CommandTree = {
	modules: [
		plannerCommands(adapters, registry, nameThreadSessions, loadHomeSync),
		setupCommands(adapters, registry, moduleDirs, machineSteps, loadHomeSync, () => commands.modules),
		ruleCommand(adapters, moduleDirs),
		...moduleCommands.map((commandsOf) => commandsOf(adapters)),
		syncCommand(adapters, threadsToShare, syncLoaders),
	],
	apart: [...apartCommands, notesCommand],
};
