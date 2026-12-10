// `kalfa agent`: the Agents of the registry (ADR 0005), for the Operator and
// for programs such as booster. The registry is written by hand; this command
// reads and checks it.
import { type Agent, readRegistry, registryPath, registryProblems, sessionAgentLine } from '../../core/agents.ts';
import { memoryHome } from '../../core/memory/home.ts';
import { sessionContext } from '../../core/memory/session-layers.ts';
import { loadProject } from '../../core/project.ts';
import { type Command, parseCommandArgs, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { agentJson, jsonOption, printJson } from '../json.ts';

function agentLines({ name, store, repositories, systems }: Agent): string[] {
	return [
		`${name}: ${store ? `store ${store}` : 'no store yet'}`,
		`  repositories: ${repositories.length ? repositories.join(', ') : 'none'}`,
		...(systems.length ? [`  live systems: ${systems.join(', ')}`] : []),
	];
}

const subcommands: Record<string, (args: string[], io: Io) => Promise<number>> = {
	async list(args, io) {
		const { values } = parseCommandArgs(args, jsonOption);
		const home = memoryHome(io.env);
		const agents = readRegistry(home);
		const problems = registryProblems(agents);
		if (values.json) {
			printJson(io, { registry: registryPath(home), agents: agents.map(agentJson), problems });
			return 0;
		}
		if (!agents.length) io.out(`no Agents: name them in ${registryPath(home)} (ADR 0005)`);
		for (const agent of agents) io.out(agentLines(agent).join('\n'));
		const { agent, notes } = sessionContext(io.env, loadProject(io.cwd));
		if (agent) io.out(`\nThis session: ${sessionAgentLine(agent)}`);
		for (const problem of [...problems, ...notes]) io.err(`kalfa: ${problem}`);
		return 0;
	},
};

export const agentCommand: Command = {
	summary: 'List the Agents of the registry, each with its Store, repositories and live systems',
	usage: 'kalfa agent list [--json]',
	async run(args, io) {
		const [sub, ...rest] = args;
		const run = sub && Object.hasOwn(subcommands, sub) ? subcommands[sub] : undefined;
		if (!run) throw new UsageError(sub ? `unknown subcommand '${sub}'` : 'give a subcommand');
		return run(rest, io);
	},
};
