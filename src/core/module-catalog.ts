// The Modules this machine can turn on: every Module in the Module folders,
// with its description and what turns it on here (the machine settings, the
// project file). `kalfa setup modules` shows it; `kalfa setup init` names its Modules.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { KalfaError } from './errors.ts';
import { isDefaultModule, listNotice, machineList, projectList, standIn } from './listed-modules.ts';
import { loadModuleSource, MODULE_FILE, moduleFolders, type ModuleKind, type ModuleManifest } from './module-source.ts';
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
	/** Whether it is on by default, so one that is off was turned off by a person. */
	isDefault: boolean;
	/** Whether kalfa recommends to turn it on, and why; absent for a core and a default Module, and where its `module.yaml` does not say. */
	advice?: ModuleManifest['advice'];
	/** Why kalfa cannot use the Module: a broken `module.yaml` or skill folder, or the name in two Module folders. */
	problem?: string;
}

/** A Module name that a list turns on and no Module folder holds. */
export interface UnknownModule {
	name: string;
	by: Extract<ModuleSwitch, 'machine' | 'project'>;
}

export interface ModuleCatalog {
	/** Sorted by name. */
	modules: ModuleEntry[];
	unknown: UnknownModule[];
	/** `unknown` in words. */
	problems: string[];
	/** What to change in those lists: a name that is gone, or one of a core Module. */
	notice?: string;
}

const firstSentence = (text: string): string => text.trim().split(/(?<=\.)\s/)[0]!.replace(/\.$/, '');

function entryOf(dirs: readonly string[], name: string, listed: ModuleSwitch[]): ModuleEntry {
	const isDefault = isDefaultModule(name);
	const folder = dirs.find((dir) => existsSync(join(dir, name, MODULE_FILE)))!;
	try {
		const { kind, description, advice, summary = firstSentence(description) } = loadModuleSource(dirs, name).manifest;
		return { name, kind, folder, description: description.trim(), summary, on: kind === 'core' ? ['core'] : listed, isDefault, advice: kind === 'core' || isDefault ? undefined : advice };
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		return { name, folder, on: listed, isDefault, problem: error.message };
	}
}

/** Every Module in `dirs`, and the names turned on that none of them holds; `project` is absent outside a repository. */
export function moduleCatalog(dirs: readonly string[], machine: Settings, project: Project | undefined): ModuleCatalog {
	const modules = moduleFolders(dirs).map((name) => entryOf(dirs, name, moduleSwitches(name, project, machine)));
	const known = new Set(modules.map((module) => module.name));
	const core = new Set(namesOn({ modules }, 'core'));
	const unknownIn = (names: readonly string[], by: UnknownModule['by']) => names.filter((name) => !known.has(standIn(name))).map((name) => ({ name, by }));
	const unknown = [...unknownIn(machine.modules, 'machine'), ...unknownIn(project?.file?.modules ?? [], 'project')];
	return {
		modules,
		unknown,
		problems: unknown.map(({ name, by }) => `${by === 'machine' ? 'the machine settings turn on' : `${PROJECT_FILE} turns on`} '${name}', and no Module folder holds it`),
		notice: listNotice([machineList(machine), projectList(project)], (name) => core.has(name)),
	};
}

/** The names of the Modules that `on` includes. */
export const namesOn = (catalog: Pick<ModuleCatalog, 'modules'>, on: ModuleSwitch): string[] => catalog.modules.filter((module) => module.on.includes(on)).map((module) => module.name);
