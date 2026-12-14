// `kalfa sync machines`: the Operator's machines, the one in use and what is in
// work on each (ADR 0004). booster reads it too, to decide which machine starts
// a card. It answers from this machine alone, so it never waits for the remote,
// and it loads without the sync itself. `kalfa sync forget` is in command.ts.
import { parseCommandArgs } from '../../src/cli/command.ts';
import { jsonOption, type MachineJson, printJson } from '../../src/cli/json.ts';
import { agentHostOf } from '../../src/core/agent-host.ts';
import { thisMachine } from '../../src/core/machine-name.ts';
import { twoHomes } from '../../src/core/memory/homes.ts';
import { ago } from '../../src/core/recap.ts';
import type { Run } from './command.ts';
import { sessionsInWork } from './in-work.ts';
import { machineLine, type Machines, machinesOf, twinHelp, twinLine, workWords, type WorkSession } from './machines.ts';
import { readOwnRef, readState } from './sync-folder.ts';

/** This machine, as it would say it of itself now. */
interface Here {
	synced?: string;
	sessions?: WorkSession[];
	/** Why the last send did not go out. */
	fault?: string;
}

function hereLines({ here, prompt }: Machines, { synced, sessions }: Here, now: Date): string[] {
	const work = sessions ? (sessions.length ? `in work: ${sessions.map(workWords).join(', ')}` : 'no worker, orchestrator or request session in work') : 'what is in work here is not known, since the session host did not answer';
	const typed = prompt ? `the Operator typed here last ${ago(new Date(prompt), now)}` : 'no prompt typed here yet';
	return [`Machine ${here}, this one: ${synced ? `last synced ${ago(new Date(synced), now)}` : 'it has not synced to its end yet'}; ${typed}; ${work}.`];
}

const machinesJson = ({ here, prompt, others, inUse }: Machines, { synced, sessions }: Here): MachineJson[] => [
	{ name: here, here: true, 'in-use': inUse === here, synced, prompt, sessions },
	...others.map(({ name, at, state, problem }) => ({ name, here: false, 'in-use': inUse === name, synced: state?.synced, prompt: state?.prompt, said: at, sessions: state?.sessions, problem })),
];

export const machines: Run = async (args, io, { hostOf = agentHostOf }) => {
	const { values } = parseCommandArgs(args, jsonOption);
	const known = machinesOf(io.env);
	if (!known) {
		const here = thisMachine(io.env);
		if (values.json) printJson(io, { syncs: false, machines: here ? [{ name: here, here: true, 'in-use': true } satisfies MachineJson] : [], problems: [] });
		else io.out(`${here ? `Machine ${here}, this one,` : 'This machine'} does not sync, so it knows no other one and is the one in use. kalfa sync init shows how it starts`);
		return 0;
	}
	const home = twoHomes(io.env)!.shared;
	const own: Here = { synced: readState(home).synced, sessions: sessionsInWork(io.env, hostOf), fault: readOwnRef(home)?.fault };
	const problems = [...(known.twin ? [`${twinLine(known.twin)} ${twinHelp(known.twin.name)}`] : []), ...(own.fault && !known.twin ? [`what this machine says of itself did not go to the others at the last try: ${own.fault}`] : [])];
	if (values.json) {
		printJson(io, { syncs: true, machines: machinesJson(known, own), problems });
		return 0;
	}
	const now = new Date();
	const lines = [...hereLines(known, own, now), ...known.others.map((machine) => machineLine(machine, { now, shown: Infinity }))];
	io.out([...lines, known.others.length ? `In use: ${known.inUse}${known.inUse === known.here ? ', this machine' : ''}` : 'No other machine is known here, so this one is in use'].join('\n'));
	for (const problem of problems) io.err(`kalfa sync: ${problem}`);
	return 0;
};
