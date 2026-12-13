// The `--machine` option of the commands that write a Memory record or a rule
// (ADR 0004): the one machine it holds on. Left out, a new one holds on every
// machine, and a changed one keeps what it names; `--all-machines` takes the
// name away.
import { thisMachine } from '../core/machine-name.ts';
import { MACHINE_NAME, MACHINE_NAME_FORM } from '../core/settings.ts';
import { UsageError } from './command.ts';

export const machineOption = { machine: { type: 'string' } } as const;
export const machineChange = { ...machineOption, 'all-machines': { type: 'boolean' } } as const;

interface MachineValues {
	machine?: string;
	'all-machines'?: boolean;
}

/** The machine that the options name, or the one it has when they say nothing. */
export function machineFrom({ machine, 'all-machines': all }: MachineValues, has?: string): string | undefined {
	if (machine !== undefined && all) throw new UsageError('give --machine or --all-machines, not both');
	if (all) return undefined;
	if (machine !== undefined && !MACHINE_NAME.test(machine)) throw new UsageError(`--machine: ${MACHINE_NAME_FORM}`);
	return machine ?? has;
}

/** What a command says of something that names a machine, so a wrong name is seen at once; nothing of what holds everywhere. */
export function machineLines(env: NodeJS.ProcessEnv, machine: string | undefined): string[] {
	if (machine === undefined) return [];
	const here = thisMachine(env);
	return [machine === here ? `It holds on this machine (${machine}) only` : `It holds on ${machine} only, not on this machine${here ? ` (${here})` : ''}: no session here loads it`];
}
