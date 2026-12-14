// What holds on one machine only (ADR 0004): a Memory record, a Hub or a rule
// that names a machine in its file. A session loads, recalls and lints only what
// holds on its own machine; a search still finds the rest. A machine without a
// name (machine-name.ts) is none of those that are named.
import { thisMachine } from '../machine-name.ts';
import { scanPack } from '../rules/pack.ts';
import { type Layer, scanLayer } from './home.ts';
import type { MemoryRecord } from './record.ts';

/** What can name the one machine it holds on: the header of a record, a rule, a search hit. */
export type OnMachine = { machine?: string };

/** Says whether something holds on this machine: it names this one, or none. */
export type HoldsHere = (thing: OnMachine) => boolean;

export function holdsHere(env: NodeJS.ProcessEnv): HoldsHere {
	const here = thisMachine(env);
	return ({ machine }) => machine === undefined || machine === here;
}

/** The records that hold on this machine. */
export const recordsHere = (records: readonly MemoryRecord[], here: HoldsHere): MemoryRecord[] => records.filter(({ header }) => here(header));

/** How many records and rules of the layers name each machine, by its name. */
export function machinesNamed(layers: readonly Layer[]): Map<string, number> {
	const counts = new Map<string, number>();
	const things = layers.flatMap((layer): OnMachine[] => [...scanLayer(layer).records.map(({ header }) => header), ...scanPack(layer).rules]);
	for (const { machine } of things) if (machine !== undefined) counts.set(machine, (counts.get(machine) ?? 0) + 1);
	return new Map([...counts].sort(([a], [b]) => a.localeCompare(b)));
}
