// Where Notes lie (ADR 0006): in the folder `notes/` of a project's layer, of a
// Personal layer, or, for what is of no one project, at the root of the Local
// home, whose content never leaves the machine. And which of these a session
// sees: one in a Shared project neither reads nor names a Note of the Local home.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readRegistries } from '../agents.ts';
import { KalfaError } from '../errors.ts';
import { allLayers, deferredDir, type Layer, NOTES_FOLDER, projectLayerOfKey } from '../memory/home.ts';
import { homeOfKey, personalLayers, type Place, placeOf, twoHomes } from '../memory/homes.ts';
import { keyOfFolder } from '../memory/notes.ts';
import { sessionContext } from '../memory/session-layers.ts';
import type { Project } from '../project.ts';

export const NOTE_LAYERS = ['project', 'personal', 'machine'] as const;
export type NoteLayer = (typeof NOTE_LAYERS)[number];

export interface NotePlace {
	layer: NoteLayer;
	/** The project key, of a project's layer alone. */
	key?: string;
	/** The Memory home that holds it. */
	home: string;
	/** The folder of the Notes; it is there once one was written. */
	dir: string;
	/** The folder of the deferred items in their old form; none for the machine's. */
	deferred?: string;
	/** Whether it is in the Shared home, so what is written there goes to every machine that syncs. */
	shared: boolean;
	/** How messages name it. */
	label: string;
}

/** The place of the Notes of a layer. */
export const placeInLayer = (env: NodeJS.ProcessEnv, layer: Layer): NotePlace => ({
	layer: layer.name,
	...(layer.name === 'project' && { key: layer.label }),
	home: layer.home,
	dir: join(layer.dir, NOTES_FOLDER),
	deferred: deferredDir(layer),
	shared: layer.home === twoHomes(env)?.shared,
	label: layer.label,
});

/** The place of what belongs to no one project: it counts as Local, as a session outside every repository does. */
export function machinePlace(env: NodeJS.ProcessEnv): NotePlace {
	const { home } = placeOf(env, undefined);
	return { layer: 'machine', home, dir: join(home, NOTES_FOLDER), shared: false, label: 'this machine' };
}

/** Every place of one home, whoever reads it: for the move of all that it holds. */
export const placesOfHome = (env: NodeJS.ProcessEnv, home: string): NotePlace[] => [
	...allLayers(home).map((layer) => placeInLayer(env, layer)),
	{ layer: 'machine', home, dir: join(home, NOTES_FOLDER), shared: home === twoHomes(env)?.shared, label: 'no project' },
];

const readsMachine = (here: Place): boolean => here.kind !== 'shared';

/** The places that a session in `project` sees: its layers, and what is of no project where it may read that. */
export function sessionPlaces(env: NodeJS.ProcessEnv, project: Project | undefined): NotePlace[] {
	const { layers, place } = sessionContext(env, project);
	return [...layers.map((layer) => placeInLayer(env, layer)), ...(readsMachine(place) ? [machinePlace(env)] : [])];
}

const holdsFiles = (dir: string | undefined): boolean => dir !== undefined && existsSync(dir) && readdirSync(dir).some((name) => !name.startsWith('.'));

/** Every place in the homes that a session at `here` reads: the Personal layers, the repository of each Agent, each other project with Notes, and what is of no project. */
export function everyPlace(env: NodeJS.ProcessEnv, here: Place): NotePlace[] {
	const stores = readRegistries(here.reads).flatMap(({ store }) => (store !== undefined && here.reads.includes(homeOfKey(env, store)) ? [store] : []));
	const agents = [...new Set(stores)].map((key) => placeInLayer(env, projectLayerOfKey(homeOfKey(env, key), key)));
	const known = new Set(agents.map(({ dir }) => dir));
	const others = here.reads
		.flatMap((home) => allLayers(home).filter(({ name }) => name === 'project').map((layer) => placeInLayer(env, layer)))
		.filter(({ dir, deferred }) => !known.has(dir) && (holdsFiles(dir) || holdsFiles(deferred)));
	const projects = [...agents, ...others].sort((a, b) => a.label.localeCompare(b.label));
	return [...personalLayers(here).map((layer) => placeInLayer(env, layer)), ...projects, ...(readsMachine(here) ? [machinePlace(env)] : [])];
}

/** The place of the project `key`, in the home of that project; refused where the session may not name it. */
export function projectPlace(env: NodeJS.ProcessEnv, here: Place, key: string): NotePlace {
	const home = homeOfKey(env, key);
	if (!here.reads.includes(home)) throw new KalfaError(`${key} is no Shared project, and a session in one reads nothing of the Local home (ADR 0004): run this in that project, or outside every repository`);
	return placeInLayer(env, projectLayerOfKey(home, key));
}

/** The place for what belongs to the project in `folder`, also with no Note and no Agent; for a folder of no repository, or one that is gone, this machine's. */
export function folderPlace(env: NodeJS.ProcessEnv, here: Place, folder: string): NotePlace {
	const key = keyOfFolder(folder);
	if (key !== undefined) return projectPlace(env, here, key);
	if (!readsMachine(here)) throw new KalfaError(`${folder} is in no Shared project, and a session in one reads nothing of the Local home (ADR 0004): run this in that folder, or outside every repository`);
	return machinePlace(env);
}

/** The Personal layer that a session at `here` writes to. */
export const personalPlace = (env: NodeJS.ProcessEnv, here: Place): NotePlace => placeInLayer(env, personalLayers(here).at(-1)!);
