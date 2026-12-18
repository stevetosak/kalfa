// The repositories of this machine whose Task Records are not in the layer of
// their project (task-store.ts): `kalfa setup doctor` names them, and no project is
// shared before its records are in the layer, since the layer is what moves.
// kalfa keeps no list of repositories, so it looks at those the session host
// knows and those that have their place written down.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { projectKey } from './memory/home.ts';
import { mainCheckout, statePath } from './private-dir.ts';
import { allPlaces, isInCheckout, readPlace } from './task-store.ts';

/** How to move them, in the repository itself. */
export const MOVE_RECORDS = 'kalfa planner task migrate --dry-run, then kalfa planner task migrate';

/** The main checkouts that kalfa can name: those of the folders `dirs`, and those with a place written down. */
export function knownCheckouts(env: NodeJS.ProcessEnv, dirs: readonly string[]): string[] {
	const known = [...dirs, ...allPlaces(env).map((place) => place.checkout)];
	return [...new Set(known.filter((dir) => existsSync(join(dir, '.git'))).map(mainCheckout))].sort();
}

/** Where the Task Records of the main checkout `main` are while the layer of its project has them not; none when they are there, or when it has none. */
export function outsideLayer(env: NodeJS.ProcessEnv, main: string): string | undefined {
	if (isInCheckout(env, main)) return `still in ${statePath(main)}`;
	const place = readPlace(env, main);
	return place && place.key !== projectKey(main) ? `under its old project key ${place.key}` : undefined;
}
