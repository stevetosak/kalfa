// `kalfa guardrails pre-push <remote> [<url>]`: the check the agent's pre-push
// hook runs (git-hooks.ts). It reads the refs on stdin and refuses, with exit
// code 1, a push that writes a protected branch of this repository's settings.
import { type Command, commandGroup, type ModuleCommands, UsageError } from '../../src/cli/command.ts';
import { moduleSettings } from '../../src/core/modules.ts';
import { loadProject } from '../../src/core/project.ts';
import { loadSettings } from '../../src/core/settings.ts';
import { guardrailsModule } from './handlers.ts';
import { protectedRefs } from './pre-push.ts';

/** It runs with the Module off too: the hook is there until the next install, and a refusal here would stop every push. */
const prePush: Command = {
	name: 'pre-push',
	audience: 'program',
	summary: 'Refuse a push to a protected branch',
	runsOff: true,
	usage: '<remote> [<url>]',
	about: 'The refs come on stdin, as git hands them to the hook.',
	async run(args, io) {
		const [remote] = args;
		if (!remote) throw new UsageError('kalfa guardrails pre-push <remote> [<url>]');
		const branches = moduleSettings(guardrailsModule, loadProject(io.cwd), loadSettings(io.env))['protected-branches'];
		const reasons = protectedRefs(await io.stdin(), branches);
		if (!reasons.length) return 0;
		io.err(`kalfa guardrails refused ${reasons.join('; ')} (remote ${remote}). Push another branch and open a pull request.`);
		return 1;
	},
};

export const guardrailsCommand = (): ModuleCommands => commandGroup({ name: 'guardrails', summary: 'No push lands on a protected branch', commands: [prePush] });
