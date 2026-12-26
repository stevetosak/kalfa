// `kalfa sync machines`: the Operator's machines, the one in use and what is in
// work on each (ADR 0004). booster reads it too, to decide which machine starts
// a card. It answers from this machine alone, so it never waits for the remote,
// and it loads without the sync itself. `kalfa sync forget` is in command.ts.
import { parseCommandArgs } from '../../src/cli/command.ts';
import { jsonOption, type MachineJson, printJson } from '../../src/cli/json.ts';
import { type Item, printList, say } from '../../src/cli/output.ts';
import { agentHostOf } from '../../src/core/agent-host.ts';
import { thisMachine } from '../../src/core/machine-name.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { ago } from '../../src/core/recap.ts';
import type { Run } from './command.ts';
import { sessionsInWork } from './in-work.ts';
import { heardWords, type Machines, machinesOf, oldKalfaOn, twinHelp, twinLine, workWords, type WorkSession } from './machines.ts';
import { readOwnRef, readState } from './sync-folder.ts';

/** This machine, as it would say it of itself now. */
interface Here {
	synced?: string;
	sessions?: WorkSession[];
	/** Why the last send did not go out. */
	fault?: string;
}

const typedWords = (prompt: string | undefined, now: Date): string => (prompt ? `you typed there ${ago(new Date(prompt), now)}` : 'no prompt typed there yet');

/** The sessions in work, a line for each. */
const workLines = (sessions: readonly WorkSession[] | undefined): Item['more'] => (sessions?.length ? sessions.map((session) => ['in work', workWords(session)] as const) : [['in work', sessions ? 'nothing' : 'not known, since its session host did not answer']]);

/** The machine in use has its mark; one whose state cannot be read says why. */
function machineItems({ here, prompt, others, inUse }: Machines, { synced, sessions }: Here, now: Date): Item[] {
	const item = (name: string, text: string, more: Item['more']): Item => ({ state: name === inUse ? 'in use' : 'idle', id: name, text, more });
	const own = `this machine; ${synced ? `last synced ${ago(new Date(synced), now)}` : 'it has not synced to its end yet'}; ${typedWords(prompt, now).replace('there', 'here')}`;
	return [
		item(here, own, workLines(sessions)),
		...others.map((machine) => {
			const { name, state, problem } = machine;
			return state ? item(name, `${heardWords(machine, now)}; ${typedWords(state.prompt, now)}`, workLines(state.sessions)) : { state: 'problem', id: name, text: `what it says of itself cannot be read here: ${problem}` };
		}),
	];
}

const machinesJson = ({ here, prompt, others, inUse }: Machines, { synced, sessions }: Here, old: readonly string[]): MachineJson[] => [
	{ name: here, here: true, 'in-use': inUse === here, synced, prompt, sessions },
	...others.map(({ name, at, state, problem }) => ({ name, here: false, 'in-use': inUse === name, synced: state?.synced, prompt: state?.prompt, said: at, sessions: state?.sessions, problem, ...(old.includes(name) && { 'old-kalfa': true as const }) })),
];

export const machines: Run = async (args, io, { hostOf = agentHostOf }) => {
	const { values } = parseCommandArgs(args, jsonOption);
	const known = machinesOf(io.env);
	if (!known) {
		const here = thisMachine(io.env);
		if (values.json) printJson(io, { syncs: false, machines: here ? [{ name: here, here: true, 'in-use': true } satisfies MachineJson] : [], problems: [] });
		else say(io, `${here ? `Machine ${here}, this one,` : 'This machine'} does not sync, so it knows no other one and is the one in use. kalfa sync init shows how it starts`);
		return 0;
	}
	const home = twoHomes(io.env)!.shared;
	const own: Here = { synced: readState(home).synced, sessions: sessionsInWork(io.env, hostOf), fault: readOwnRef(home)?.fault };
	const problems = [...(known.twin ? [`${twinLine(known.twin)} ${twinHelp(known.twin.name)}`] : []), ...(own.fault && !known.twin ? [`what this machine says of itself did not go to the others at the last try: ${own.fault}`] : [])];
	if (values.json) {
		printJson(io, { syncs: true, machines: machinesJson(known, own, oldKalfaOn(io.env, home)), problems });
		return 0;
	}
	printList(io, { title: ['Machines', `${known.others.length + 1}`, `${known.inUse} is in use`], groups: [{ items: machineItems(known, own, new Date()) }] });
	for (const problem of problems) io.err(`kalfa sync: ${problem}`);
	return 0;
};
