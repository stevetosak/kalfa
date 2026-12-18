// The shim as the build writes it: kalfa-hook.sh with what it has to know
// without starting Node, each from the one place in the code that says it.
import { eventTable } from '../core/fast-path.ts';
import { UNTYPED_PROMPT } from '../core/typed-prompt.ts';
import { plannerModule } from '../../modules/planner/handlers.ts';
import { coreModule } from '../modules/core.ts';

const CORE_TABLE = eventTable([coreModule, plannerModule]);

const isFiltered = (line: string): boolean => line.includes('\t');

/** `template` with the events of the Core and the core Modules, which no table has to turn on, or the lines `table` of an event table, and the pattern of the prompts that nobody typed. */
export function shimText(template: string, table: readonly string[] = CORE_TABLE): string {
	const filters = table.filter(isFiltered).join('\n');
	// The shim has them in single quotes.
	if (filters.includes("'")) throw new Error('a filter of a core Module has no single quote');
	// A function gives the text as it is; in a string, $ has a meaning of its own.
	return template
		.replace('@CORE_EVENTS@', () => table.filter((line) => !isFiltered(line)).join(' '))
		.replace('@CORE_FILTERS@', () => filters)
		.replace('@UNTYPED_PROMPT@', () => UNTYPED_PROMPT);
}
