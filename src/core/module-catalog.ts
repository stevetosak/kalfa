// The Modules this machine can turn on: every Module in the Module folders,
// with its description and what turns it on here (the machine settings, the
// project file). `kalfa setup modules` shows it; `kalfa setup init` names its Modules.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { KalfaError } from './errors.ts';
import { listNotice, machineList, projectList, standIn } from './listed-modules.ts';
import { loadModuleSource, MODULE_FILE, moduleFolders, type ModuleKind } from './module-source.ts';
import { type ModuleSwitch, moduleSwitches } from './modules.ts';
import { PROJECT_FILE, type Project } from './project.ts';
import type { Settings } from './settings.ts';

export interface ModuleEntry {
	name: string;
	/** From its `module.yaml`; absent when the Module has a problem. */
	kind?: ModuleKind;
	/** The Module folder that holds it; the first one when it is in more than one. */
	folder: string;
	/** From its `module.yaml`; absent when the Module has a problem. */
	description?: string;
	/** The `summary` of its `module.yaml`, else the first sentence of the description. */
	summary?: string;
	/** What turns it on here: `core` alone for a core Module; empty when it is off. */
	on: ModuleSwitch[];
	/** Why kalfa cannot use the Module: a broken `module.yaml` or skill folder, or the name in two Module folders. */
	problem?: string;
}

export interface ModuleCatalog {
	/** Sorted by name. */
	modules: ModuleEntry[];
	/** The Module names that the machine settings or the project file turn on and no Module folder holds. */
	problems: string[];
	/** What to change in those lists: a name that is gone, or one of a core Module. */
	notice?: string;
}

const firstSentence = (text: string): string => text.trim().split(/(?<=\.)\s/)[0]!.replace(/\.$/, '');

function entryOf(dirs: readonly string[], name: string, listed: ModuleSwitch[]): ModuleEntry {
	const folder = dirs.find((dir) => existsSync(join(dir, name, MODULE_FILE)))!;
	try {
		const { kind, description, summary = firstSentence(description) } = loadModuleSource(dirs, name).manifest;
		return { name, kind, folder, description: description.trim(), summary, on: kind === 'core' ? ['core'] : listed };
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { name, folder, on: listed, problem: error.message };
	}
}

/** Every Module in `dirs`, and the names turned on that none of them holds; `project` is absent outside a repository. */
export function moduleCatalog(dirs: readonly string[], machine: Settings, project: Project | undefined): ModuleCatalog {
	const modules = moduleFolders(dirs).map((name) => entryOf(dirs, name, moduleSwitches(name, project, machine)));
	const known = new Set(modules.map((module) => module.name));
	const core = new Set(namesOn({ modules }, 'core'));
	const unknown = (names: readonly string[], turnsOn: string) => names.filter((name) => !known.has(standIn(name))).map((name) => `${turnsOn} '${name}', and no Module folder holds it`);
	return {
		modules,
		problems: [...unknown(machine.modules, 'the machine settings turn on'), ...unknown(project?.file?.modules ?? [], `${PROJECT_FILE} turns on`)],
		notice: listNotice([machineList(machine), projectList(project)], (name) => core.has(name)),
	};
}

/** The names of the Modules that `on` includes. */
export const namesOn = (catalog: Pick<ModuleCatalog, 'modules'>, on: ModuleSwitch): string[] => catalog.modules.filter((module) => module.on.includes(on)).map((module) => module.name);
