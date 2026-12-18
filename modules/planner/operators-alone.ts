// What an agent's shell refuses of the Notes (ADR 0006): the rights of the
// Operator (`--operator`), and `kalfa planner note apply`, with which booster
// writes what the Operator did in its window. The command itself takes
// --operator from whoever gives it, so this is the one place that tells an agent
// from the Operator. It guards against a mistake: the text is read as it
// stands, so a command hidden in a script or a variable gets through, and a text
// that only names one is refused.
import type { Handler } from '../../src/core/modules.ts';

/** What can stand between two words of a command line: blanks, quotes, and a line that goes on. */
const GAP = `["'\\\\\\s]+`;
// The word `note` alone, so every way to call the group counts: by its name, by an alias, or through the file of the CLI.
const APPLY = new RegExp(`\\bnote${GAP}apply\\b`);
const OPERATOR = /\bnote\b[^]*--operator\b/;

/** For the shim: a payload with neither of these starts no Node. */
export const OPERATORS_ALONE_FILTER = '--operator|note.*apply';

const FILE_HINT = 'A text that only names it goes in a file (Write tool), not on the command line.';

/** Why an agent may not run the command line; none when it may. */
export function refusedToAgent(command: string): string | undefined {
	if (APPLY.test(command)) return `kalfa planner refused: kalfa planner note apply is for booster, which writes with it what the Operator did. Use kalfa planner note add and change. ${FILE_HINT}`;
	if (OPERATOR.test(command)) return `kalfa planner refused: --operator is the Operator's alone: it sets a Note ready, changes their words or what they gave it, and moves it between this machine and the Shared home. Tell the Operator the id of the Note and what to do with it. ${FILE_HINT}`;
	return undefined;
}

export const refuseOperatorsAlone: Handler = (event) => {
	const block = event.name === 'command.before' ? refusedToAgent(event.command) : undefined;
	return block ? { block } : undefined;
};
