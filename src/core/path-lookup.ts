// Whether a program is on PATH, as a shell finds it: an executable file in one
// of PATH's folders. The session hosts' drivers use it to tell whether the
// host's program is there before they call it.
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

export function onPath(env: NodeJS.ProcessEnv, program: string): boolean {
	return (env.PATH ?? '').split(delimiter).some((dir) => {
		if (!dir) return false;
		try {
			accessSync(join(dir, program), constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});
}
