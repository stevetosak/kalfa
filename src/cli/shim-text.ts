// The shim as the build writes it: kalfa-hook.sh with what it has to know
// without starting Node, each from the one place in the code that says it.
import { type CoreEventName } from '../core/events.ts';
import { handledEvents } from '../core/fast-path.ts';
import { UNTYPED_PROMPT } from '../core/typed-prompt.ts';
import { plannerModule } from '../../modules/planner/handlers.ts';
import { coreModule } from '../modules/core.ts';

/** `template` with the events of the Core and the core Modules, which no table has to turn on, or `events`, and the pattern of the prompts that nobody typed. */
export function shimText(template: string, events: readonly CoreEventName[] = handledEvents([coreModule, plannerModule])): string {
	// A function gives the text as it is; in a string, $ has a meaning of its own.
	return template.replace('@CORE_EVENTS@', () => events.join(' ')).replace('@UNTYPED_PROMPT@', () => UNTYPED_PROMPT);
}
