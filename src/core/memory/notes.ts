// The places of booster's notes (ADR 0004): one JSON file per note, in the
// folder `notes/` of its project's layer, so a note is in the home of its
// project and goes where the layer goes. This names the places for a booster that
// writes, changes and removes the files itself, without the home's lock. Only
// `kalfa planner note` reads what they say (src/core/planner), as Notes; it ends
// this way of writing with the move of a home to the number 7 (ADR 0006).
//
// What has no project has its notes at the root of the Local home, beside its
// layers: the Personal layer there goes to the Shared home when a machine starts
// to sync, and such a note must not go with it.
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { repoRootOf } from '../project.ts';
import { allLayers, isUnfinishedNote, type Layer, NOTES_FOLDER, projectKey, projectLayerOfKey } from './home.ts';
import { homeOfKey, isShared, type Place, placeOf, twoHomes } from './homes.ts';

export interface NotesPlace {
	/** The folder; it is there once booster has made it. */
	dir: string;
	/** Whether it is in the Shared home, so what is written there goes to every machine that syncs. */
	shared: boolean;
	/** The project key; none for the notes that belong to no repository. */
	key?: string;
}

const inLayer = (layer: Layer, shared: boolean): NotesPlace => ({ dir: join(layer.dir, NOTES_FOLDER), shared, key: layer.label });

/** The place of what belongs to no repository: it counts as Local, as a session there does. */
const withoutProject = (env: NodeJS.ProcessEnv): NotesPlace => ({ dir: join(placeOf(env, undefined).home, NOTES_FOLDER), shared: false });

/** The project key of `folder`; none outside a repository. A folder that is gone has none either: a repository above it is not the one it was in. */
export function keyOfFolder(folder: string): string | undefined {
	if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return undefined;
	const root = repoRootOf(realpathSync(folder));
	return root && projectKey(root);
}

/** The place of the notes of the project in `folder`, with or without a `kalfa.yaml`. */
export function notesPlaceOf(env: NodeJS.ProcessEnv, folder: string): NotesPlace {
	const key = keyOfFolder(folder);
	return key === undefined ? withoutProject(env) : inLayer(projectLayerOfKey(homeOfKey(env, key), key), isShared(env, key));
}

const holdsNotes = ({ dir }: NotesPlace): boolean => existsSync(dir) && readdirSync(dir).some((name) => !isUnfinishedNote(join(NOTES_FOLDER, name)));

/** Every place that holds notes, in the homes that a session at `here` reads. */
export function placesWithNotes(env: NodeJS.ProcessEnv, here: Place): NotesPlace[] {
	const shared = twoHomes(env)?.shared;
	const projects = here.reads.flatMap((home) => allLayers(home).filter((layer) => layer.name === 'project').map((layer) => inLayer(layer, home === shared)));
	return [...projects, ...(here.kind === 'shared' ? [] : [withoutProject(env)])].filter(holdsNotes);
}

/** The notes of a project on the sync list that are still in the Local home: the same memory that `kalfa sync add` has to move. */
export const isNotesLeftBehind = (env: NodeJS.ProcessEnv, { key, shared }: NotesPlace): boolean => key !== undefined && !shared && isShared(env, key);
