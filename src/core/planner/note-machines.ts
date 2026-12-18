// The two names of a machine (ADR 0006). A card has the one that booster took
// from the host, once, when it first kept a card there; a Note has kalfa's, a
// machine setting. Each program starts a ready card only on the machine with its
// own name for it, so a name that nobody translates is work that never starts.
//
// kalfa knows both names of this machine alone. A machine that shares the home
// has only its kalfa name here, so a card with exactly that name is taken to be
// of it: without the setting, kalfa takes the name from the host as well. Any
// other name only the Operator can tell.
import { KalfaError } from '../errors.ts';
import { thisMachine } from '../machine-name.ts';
import { knownMachineNames } from '../memory/home-raise.ts';
import { type BoardState, boardState } from './board-state.ts';
import type { Note } from './note.ts';

export class MachineNames {
	/** What booster keeps on this machine. */
	readonly board: BoardState;
	private readonly here?: string;
	private readonly known: ReadonlySet<string>;
	/** What the Operator said: booster's name, then kalfa's. */
	private readonly told: ReadonlyMap<string, string>;

	constructor(env: NodeJS.ProcessEnv, homes: readonly string[], told: ReadonlyMap<string, string> = new Map(), host?: string) {
		this.board = boardState(env, host);
		this.here = thisMachine(env);
		this.known = new Set(homes.flatMap(knownMachineNames).filter((name) => name !== this.here));
		this.told = told;
	}

	/** Those of these machines, by kalfa's names, that are not this one. */
	others(machines: readonly string[]): string[] {
		return [...new Set(machines)].filter((name) => name !== this.here);
	}

	/** Refuses a name that the Operator gave for a machine when kalfa knows none with it: a typing error would be work that never starts. */
	check(given: Iterable<string>): void {
		for (const name of given) if (name !== this.here && !this.known.has(name)) throw new KalfaError(`kalfa knows no machine ${name}: it knows ${[this.here, ...this.known].filter(Boolean).join(', ') || 'none'}`);
	}

	/** kalfa's name of the machine that booster calls `name`; none when nothing here tells it. */
	ofBoard(name: string): string | undefined {
		return this.told.get(name) ?? (name === this.board.machine ? this.here : this.known.has(name) ? name : undefined);
	}

	/** booster's name of the machine that kalfa calls `name`: the one that the card had, where it is of the same machine. */
	toBoard(name: string, had?: string): string {
		if (had !== undefined && (had === name || this.ofBoard(had) === name)) return had;
		if (name === this.here) return this.board.machine;
		return [...this.told].find(([, kalfa]) => kalfa === name)?.[0] ?? name;
	}
}

/** The Note with its machines named by `nameOf`. */
export function withMachines(note: Note, nameOf: (name: string, part: 'made' | 'ready') => string): Note {
	const { made, ready } = note;
	return {
		...note,
		made: made.machine === undefined ? made : { ...made, machine: nameOf(made.machine, 'made') },
		...(ready && { ready: ready.machine === undefined ? ready : { ...ready, machine: nameOf(ready.machine, 'ready') } }),
	};
}
