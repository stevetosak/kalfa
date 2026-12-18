// The Node of kalfa's hooks where PATH has none. A harness that an app started,
// not a shell, has the system's PATH; on macOS that is
// /usr/bin:/bin:/usr/sbin:/sbin, with no Node in it, so every hook would end
// with "node: not found". `kalfa setup install` therefore writes where Node is into
// `node` in the machine config folder, and `kalfa-node` (src/cli/kalfa-node.sh),
// which the hook shim and the agent's git hooks start Node with, reads it when
// PATH has none. A Node on PATH always comes first. The file has a path per
// line, and the first that is there counts.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { machineConfigDir } from './machine-paths.ts';
import { isExecutable, programsOnPath } from './path-lookup.ts';
import { samePath } from './same-path.ts';

/** The file that names the Node; kalfa-node.sh reads the same path. */
export const hookNodePath = (env: NodeJS.ProcessEnv): string => join(machineConfigDir(env), 'node');

/**
 * The Node this runs on: as PATH names it, then the file itself. A package
 * manager keeps its link over an update and replaces the file behind it; a
 * version manager can have a link for one shell only, and keeps the file.
 */
function currentNode(env: NodeJS.ProcessEnv): string[] {
	const link = programsOnPath(env, 'node').find((path) => samePath(path, process.execPath));
	return [...new Set([link ?? process.execPath, process.execPath])];
}

/** The recorded paths; none without a record. */
function recordedNode(env: NodeJS.ProcessEnv): string[] {
	try {
		return readFileSync(hookNodePath(env), 'utf8').split('\n').filter(Boolean);
	} catch {
		return [];
	}
}

/** Records the Node this runs on; returns the report line, or none when it is recorded already. */
export function recordHookNode(env: NodeJS.ProcessEnv, dryRun: boolean): string[] {
	const node = currentNode(env);
	if (isDeepStrictEqual(recordedNode(env), node)) return [];
	const path = hookNodePath(env);
	if (!dryRun) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, node.map((line) => `${line}\n`).join(''));
	}
	return [`the hooks' Node: ${node.join(', else ')}, for a harness whose PATH has none (${path})`];
}

/** Removes the record; returns the report line, or none when there is no record. */
export function forgetHookNode(env: NodeJS.ProcessEnv, dryRun: boolean): string[] {
	const path = hookNodePath(env);
	if (!existsSync(path)) return [];
	if (!dryRun) rmSync(path, { force: true });
	return [`the hooks' Node: remove ${path}`];
}

/** For `kalfa setup doctor`: the recorded Node, or what is wrong with the record. */
export function hookNodeLine(env: NodeJS.ProcessEnv): string {
	const recorded = recordedNode(env);
	if (!recorded.length) return 'problem: not recorded, so a harness whose PATH has no Node runs no kalfa hook; run kalfa setup install';
	const node = recorded.find(isExecutable);
	return node ? `${node} (used when the PATH of a hook has none)` : `problem: the recorded Node is gone (${recorded.join(', ')}); run kalfa setup install`;
}
