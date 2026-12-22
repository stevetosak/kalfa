// The sync Module's events (ADR 0004): what a turn, a Section or a Task wrote
// goes out in the background, with the unfinished code of the checkout it was in. The sync of a session start is no handler, since
// it has to run before the Core's own (src/core/home-sync.ts).
import type { GateContext, Handler, ModuleDefinition } from '../../src/core/modules.ts';
import { startApart } from './apart.ts';
import { isSetUp, isSyncOn, SYNC_MODULE } from './settings.ts';

/** The machine settings alone decide: a `kalfa.yaml` with this Module makes no machine sync. */
const syncs = ({ settings }: GateContext): boolean => isSyncOn(settings);

const send: Handler = (event, { env, project }) => {
	if (!event.subagent) startApart(env, 'now', project?.root);
	return undefined;
};

export const syncModule = {
	name: SYNC_MODULE,
	setup: { command: 'kalfa sync init', isDone: isSetUp },
	// A harness without turn.end sends at the close of a Section.
	when: { 'turn.end': syncs, 'section.close': syncs, 'task.close': syncs },
	handlers: { 'turn.end': send, 'section.close': send, 'task.close': send },
} satisfies ModuleDefinition;
