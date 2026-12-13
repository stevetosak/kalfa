// `kalfa agent`: the Agents of the registry (ADR 0005), for the Operator and
// for programs such as booster. The registry is written by hand; this command
// reads and checks it.
import { type Agent, placementProblems, readRegistries, registryPath, registryProblems, sessionAgentLine } from '../../core/agents.ts';
import { sessionContext } from '../../core/memory/session-layers.ts';
import { loadProject } from '../../core/project.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { agentJson, jsonOption, printJson } from '../json.ts';

function agentLines({ name, store, systems }: Agent): string[] {
	return [
		`${name}: ${store ? `store ${store}` : 'no store yet'}`,
		...(systems.length ? [`  live systems: ${systems.join(', ')}`] : []),
	];
}

const subcommands: Record<string, (args: string[], io: Io) => Promise<number>> = {
	async list(args, io) {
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

export const agentCommand: Command = {
	summary: 'List the Agents of the registry, each with its Store (the repository it owns) and live systems',
	usage: 'kalfa agent list [--json]',
	async run(args, io) {
		const [sub, ...rest] = args;
		const run = sub && Object.hasOwn(subcommands, sub) ? subcommands[sub] : undefined;
		if (!run) throw new UsageError(sub ? `unknown subcommand '${sub}'` : 'give a subcommand');
		return run(rest, io);
	},
};
