// The Module names that a person wrote in a `modules:` list, read as the Modules
// they mean today. A list is edited by hand on each machine and in each
// repository, so a name that is gone still turns on what has its work now, and
// a name that is not needed stays harmless; one notice says what to change.
import { PROJECT_FILE, type Project } from './project.ts';
import type { Settings } from './settings.ts';

/** The Modules that are gone, each with the one that has its work now. */
const GONE_MODULES: Readonly<Record<string, string>> = { plans: 'planner', requests: 'agents' };

/** The Module that `name` in a list turns on now. */
export const standIn = (name: string): string => (Object.hasOwn(GONE_MODULES, name) ? GONE_MODULES[name]! : name);

/** The Modules that a list turns on, each once and by its name of today. */
export const currentNames = (listed: readonly string[]): string[] => [...new Set(listed.map(standIn))];

/** The Modules that are on where the machine settings do not say otherwise: the Operator's main way to work. */
export const DEFAULT_MODULES: readonly string[] = ['agents', 'memory', 'sync'];

export const isDefaultModule = (name: string): boolean => DEFAULT_MODULES.includes(name);

/**
 * A sync that is set up is on by its name alone, which `kalfa sync init` writes:
 * where the name is gone, a person took it out, and this Module sends the memory
 * of the machine to a remote.
 */
const isOnByNameAlone = (name: string, machine: Settings): boolean => name === 'sync' && machine.settings?.[name] !== undefined;

/** The default Modules that the machine settings do not turn off. */
export function defaultsOn(machine: Settings): string[] {
	const off = currentNames(machine['modules-off'] ?? []);
	return DEFAULT_MODULES.filter((name) => !off.includes(name) && !isOnByNameAlone(name, machine));
}

/** The Modules that are on in every repository of this machine, but for the core ones: those the settings name, then the defaults. */
export const machineModules = (machine: Settings): string[] => [...new Set([...currentNames(machine.modules), ...defaultsOn(machine)])];

/** A list of Modules to turn on, with the words for where it stands. */
export interface ModuleList {
	where: string;
	names: readonly string[];
}

export const machineList = (machine: Settings): ModuleList => ({ where: 'modules: of the machine settings', names: machine.modules });
export const projectList = (project: Project | undefined): ModuleList => ({ where: `modules: of ${PROJECT_FILE}`, names: project?.file?.modules ?? [] });

/** What to change in the lists, in one line: a name that is gone, and one of a core Module, which is on without it. */
export function listNotice(lists: readonly ModuleList[], isCore: (name: string) => boolean): string | undefined {
	const says = lists.flatMap(({ where, names }) =>
		names.flatMap((name) => {
			const now = standIn(name);
			const core = isCore(now);
			if (now === name && !core) return [];
			const named = now === name ? name : `${name}, which is now ${now}`;
			return [`${where} names ${named}; ${core ? `the core Module ${now} is always on, so the name can go` : `write ${now} in its place`}`];
		}),
	);
	return says.length ? says.join('. ') : undefined;
}
