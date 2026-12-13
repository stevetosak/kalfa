// The sync Module's settings, `settings.sync`, and whether this machine syncs.
// They are read from the machine settings alone: `kalfa.yaml` is in a
// repository, and none of those may say where this machine's memory goes (ADR
// 0004). `kalfa sync init` writes them and turns the Module on.
import { z } from 'zod';
import { KalfaError } from '../../src/core/errors.ts';
import { loadSettings, type Settings, settingsPath } from '../../src/core/settings.ts';
import { parseRemote, type Remote } from './remote.ts';

export const SYNC_MODULE = 'sync';

const syncSettings = z.strictObject({
	/** The private repository that the Operator's machines share: an ssh URL, or a path on this machine. */
	remote: z.string().min(1),
	/** The file of the ssh key that opens it, and nothing else. */
	key: z.string().startsWith('/', 'the key file is an absolute path').optional(),
});

/** Where a machine's Shared home goes and what opens it. */
export interface SyncTarget {
	remote: Remote;
	key?: string;
}

/** The target in the settings, whether the Module is on or not. */
export function configuredTarget(env: NodeJS.ProcessEnv, settings: Settings = loadSettings(env)): SyncTarget | undefined {
	const raw = settings.settings?.[SYNC_MODULE];
	if (raw === undefined) return undefined;
	const checked = syncSettings.safeParse(raw);
	if (!checked.success) throw new KalfaError(`${settingsPath(env)}: settings.${SYNC_MODULE} is not valid:\n${z.prettifyError(checked.error)}`);
	return { remote: parseRemote(checked.data.remote), key: checked.data.key };
}

/** The target of a machine that syncs: the Module is on in the machine settings and has a remote. */
export function syncTarget(env: NodeJS.ProcessEnv): SyncTarget | undefined {
	const settings = loadSettings(env);
	return settings.modules.includes(SYNC_MODULE) ? configuredTarget(env, settings) : undefined;
}
