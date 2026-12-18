// The name of this machine (ADR 0004): what its records, its file of Active
// days and its ref of the sync are told apart by. It is a machine setting,
// because a hostname can change with the network; without the setting it is the
// first label of the hostname.
import { hostname } from 'node:os';
import { KalfaError } from './errors.ts';
import { loadSettings, MACHINE_NAME } from './settings.ts';

export interface MachineName {
	name: string;
	from: 'settings' | 'hostname';
}

export function machineName(env: NodeJS.ProcessEnv = process.env, host = hostname()): MachineName {
	const set = loadSettings(env).machine;
	if (set) return { name: set, from: 'settings' };
	const name = host.split('.')[0]!.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
	if (!MACHINE_NAME.test(name)) throw new KalfaError(`the hostname '${host}' gives this machine no name: set machine: in the machine settings`);
	return { name, from: 'hostname' };
}

/** This machine's name for what carries it, a Section or the name of a session; none where the settings or the hostname give none, since no session fails for its name (`kalfa setup doctor` says why). */
export function thisMachine(env: NodeJS.ProcessEnv): string | undefined {
	try {
		return machineName(env).name;
	} catch (error) {
		if (error instanceof KalfaError) return undefined;
		throw error;
	}
}
