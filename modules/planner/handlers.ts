// The core Module planner: the work data of every repository. At session start
// it gives the count of the work that is no Task yet (waiting-work.ts), and the
// wake for a continue word. In an agent's shell it refuses what is the
// Operator's alone (operators-alone.ts). The Plans, Tasks and the Recap in
// the session report are in session-report.ts, the continue word in continue.ts,
// the handlers of a compaction in compaction.ts; the skills are the rest.
import type { CoreEvent, HandlerResult } from '../../src/core/events.ts';
import type { Handler, HandlerContext, ModuleDefinition } from '../../src/core/modules.ts';
import { compactAfter, compactBefore } from './compaction.ts';
import { continueWord, firstPromptWake } from './continue.ts';
import { OPERATORS_ALONE_FILTER, refuseOperatorsAlone } from './operators-alone.ts';
import { waitingWork } from './waiting-work.ts';

function sessionStart(event: CoreEvent, context: HandlerContext): HandlerResult | undefined {
	if (event.name !== 'session.start' || event.subagent) return undefined;
	const wake = context.project && firstPromptWake(context.project, context.env, event.source);
	const result = { ...waitingWork(context), ...(wake && { wake }) };
	return Object.keys(result).length ? result : undefined;
}

/** Without a task list the Section stays in the record only. */
const taskListMapping: Handler = (event, { capabilities }) => {
	if (event.name !== 'section.close' || !capabilities.has('task-list')) return undefined;
	return { context: `Task list: mark the item for "${event.section.title}" completed.` };
};

export const plannerModule = {
	name: 'planner',
	kind: 'core',
	// The shim has this filter built in, since no list turns a core Module on.
	filters: { 'command.before': OPERATORS_ALONE_FILTER },
	failClosed: ['command.before'],
	handlers: { 'session.start': sessionStart, 'command.before': refuseOperatorsAlone, 'prompt.submit': continueWord, 'compact.before': compactBefore, 'compact.after': compactAfter, 'section.close': taskListMapping },
	wakeOnly: { 'prompt.submit': true },
} satisfies ModuleDefinition;
