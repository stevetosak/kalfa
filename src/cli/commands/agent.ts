// `kalfa agents list`: the Agents of the registry (ADR 0005), for the Operator and
// for programs such as booster. The registry is written by hand; this command
// reads and checks it.
import { type Agent, placementProblems, readRegistries, registryPath, registryProblems, sessionAgentLine } from '../../core/agents.ts';
import { sessionContext } from '../../core/memory/session-layers.ts';
import { loadProject } from '../../core/project.ts';
import { type Command, parseCommandArgs } from '../command.ts';
import { agentJson, jsonOption, printJson } from '../json.ts';

function agentLines({ name, store, systems }: Agent): string[] {
	return [
		`${name}: ${store ? `store ${store}` : 'no store yet'}`,
		...(systems.length ? [`  live systems: ${systems.join(', ')}`] : []),
	];
}

/** It runs with the Module agents off too: the memory layers and the session start read the registry there, and booster asks for it. */
export const listAgents: Command = {
	name: 'list',
	audience: 'person',
	summary: 'The Agents, what each owns, and the one of this session',
	usage: '[--json]',
	old: [{ name: 'agent list' }],
	runsOff: true,
	async run(args, io) {
		const { values } = parseCommandArgs(args, jsonOption);
		const { place, agent, notes } = sessionContext(io.env, loadProject(io.cwd));
		const agents = readRegistries(place.reads);
		const problems = [...registryProblems(agents), ...placementProblems(io.env, place, agents)];
		if (values.json) {
			printJson(io, { registry: registryPath(place.home), agents: agents.map(agentJson), problems });
			return 0;
		}
		if (!agents.length) io.out(`no Agents: name them in ${registryPath(place.home)} (ADR 0005)`);
		for (const agent of agents) io.out(agentLines(agent).join('\n'));
		if (agent) io.out(`\nThis session: ${sessionAgentLine(agent)}`);
		for (const problem of [...problems, ...notes]) io.err(`kalfa: ${problem}`);
		return 0;
	},
};
