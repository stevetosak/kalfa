// Where a program is on PATH, as a shell finds it: an executable file in one
// of PATH's folders. The session hosts' drivers use it to tell whether the
// host's program is there before they call it.
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export function isExecutable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Every `program` on PATH, the one a shell runs first. */
export const programsOnPath = (env: NodeJS.ProcessEnv, program: string): string[] =>
	(env.PATH ?? '')
		.split(delimiter)
		.filter(Boolean)
		.map((dir) => join(dir, program))
		.filter(isExecutable);

export const onPath = (env: NodeJS.ProcessEnv, program: string): boolean => programsOnPath(env, program).length > 0;
