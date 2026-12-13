// The Node of kalfa's hooks where PATH has none. A harness that an app started,
// not a shell, has the system's PATH; on macOS that is
// /usr/bin:/bin:/usr/sbin:/sbin, with no Node in it, so every hook would end
// with "node: not found". `kalfa install` therefore writes where Node is into
// `node` in the machine config folder, and `kalfa-node` (src/cli/kalfa-node.sh),
// which the hook shim and the agent's git hooks start Node with, reads it when
// PATH has none. A Node on PATH always comes first.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { machineConfigDir } from './machine-paths.ts';
import { programsOnPath } from './path-lookup.ts';
import { samePath } from './same-path.ts';

/** The file that names the Node; kalfa-node.sh reads the same path. */
export const hookNodePath = (env: NodeJS.ProcessEnv): string => join(machineConfigDir(env), 'node');

/**
 * The Node this runs on, as PATH names it: a package manager keeps that link
 * over an update, while the file behind it (`process.execPath`) is replaced.
 */
const currentNode = (env: NodeJS.ProcessEnv): string => programsOnPath(env, 'node').find((path) => samePath(path, process.execPath)) ?? process.execPath;

function recordedNode(env: NodeJS.ProcessEnv): string | undefined {
	try {
		return readFileSync(hookNodePath(env), 'utf8').trim() || undefined;
	} catch {
		return undefined;
	}
}

/** Records the Node this runs on; returns the report line, or none when it is recorded already. */
export function recordHookNode(env: NodeJS.ProcessEnv, dryRun: boolean): string[] {
	const node = currentNode(env);
	if (recordedNode(env) === node) return [];
	const path = hookNodePath(env);
	if (!dryRun) {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, `${node}\n`);
	}
	return [`the hooks' Node: ${node}, for a harness whose PATH has none (${path})`];
}

/** Removes the record; returns the report line, or none when there is no record. */
export function forgetHookNode(env: NodeJS.ProcessEnv, dryRun: boolean): string[] {
	if (recordedNode(env) === undefined) return [];
	const path = hookNodePath(env);
	if (!dryRun) rmSync(path, { force: true });
	return [`the hooks' Node: remove ${path}`];
}

/** For `kalfa doctor`: the recorded Node, or what is wrong with the record. */
export function hookNodeLine(env: NodeJS.ProcessEnv): string {
	const node = recordedNode(env);
	if (!node) return 'problem: not recorded, so a harness whose PATH has no Node runs no kalfa hook; run kalfa install';
	const works = programsOnPath({ PATH: dirname(node) }, 'node').length > 0;
	return works ? `${node} (used when the PATH of a hook has none)` : `problem: ${node} is gone; run kalfa install`;
}
