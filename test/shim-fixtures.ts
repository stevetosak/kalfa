// The shim as the build writes it, for the tests of what it does without Node.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shimText } from '../src/cli/shim-text.ts';
import type { CoreEventName } from '../src/core/events.ts';
import { tempDir } from './helpers.ts';

/** Writes the shim into `dir`, with the Core's own events or `events`, and returns its path. */
export function shimIn(dir: string, events?: readonly CoreEventName[]): string {
	const shim = join(dir, 'kalfa-hook');
	writeFileSync(shim, shimText(readFileSync('src/cli/kalfa-hook.sh', 'utf8'), events));
	copyFileSync('src/cli/kalfa-node.sh', join(dir, 'kalfa-node'));
	chmodSync(join(dir, 'kalfa-node'), 0o755);
	return shim;
}

let shim: string | undefined;

/** A session of the machine gets `prompt`, as the harness gives it to the hook. No Node runs. */
export function gets(env: NodeJS.ProcessEnv, prompt: string): void {
	const { status, stderr } = spawnSync('bash', [(shim ??= shimIn(tempDir())), 'claude', 'prompt.submit'], { cwd: tempDir(), input: JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit', prompt }), env: { ...env, KALFA_NODE: 'true' }, encoding: 'utf8' });
	if (status !== 0 || stderr) throw new Error(`the shim ended with ${status}: ${stderr}`);
}
