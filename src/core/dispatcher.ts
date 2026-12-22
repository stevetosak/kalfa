// The Dispatcher runs the handlers of the Core, of the core Modules and of the
// enabled optional ones for one Core event, in that order, and merges their results. It owns the wakes
// (core/wake.ts): it takes the session's wake for the event before the
// handlers run, gives each Module its own data, and writes the wakes the
// handlers ask for. Their context is fitted under the harness's cap
// (context-fit.ts). Background context comes last, into the room the others
// leave of it, and not with an event that a handler blocks or stops, since no
// turn reads it then.
import { fitContext, type ModuleContext } from './context-fit.ts';
import type { Background, CoreEvent, DispatchResult, HandlerResult } from './events.ts';
import { BLOCKING_EVENTS, contextText, STOPPING_EVENTS } from './events.ts';
import { currentNames, defaultsOn, listNotice, machineList, projectList } from './listed-modules.ts';
import { CORE_MODULE, type HandlerContext, handlesEvent, type ModuleDefinition } from './modules.ts';
import { isPrivateDirIgnored } from './private-dir.ts';
import { setWake, takeWake } from './wake.ts';

const coreNames = (registry: ReadonlyMap<string, ModuleDefinition>) => [...registry.values()].filter(({ kind }) => kind === 'core').map(({ name }) => name);

/**
 * The Modules that run in this context, each once: the Core, the core Modules,
 * then the machine's own Modules, then those the project file adds, then the
 * default ones that no list names, so a list keeps its order.
 */
export function activeModules(
	registry: ReadonlyMap<string, ModuleDefinition>,
	context: Pick<HandlerContext, 'project' | 'settings'>,
): { modules: ModuleDefinition[]; unknown: string[] } {
	const names = new Set([CORE_MODULE, ...coreNames(registry), ...currentNames([...context.settings.modules, ...(context.project?.file?.modules ?? [])]), ...defaultsOn(context.settings).filter((name) => registry.has(name))]);
	const modules: ModuleDefinition[] = [];
	const unknown: string[] = [];
	for (const name of names) {
		const module = registry.get(name);
		if (module) modules.push(module);
		else if (name !== CORE_MODULE) unknown.push(name);
	}
	return { modules, unknown };
}

export async function dispatch(event: CoreEvent, registry: ReadonlyMap<string, ModuleDefinition>, context: HandlerContext): Promise<DispatchResult> {
	const result: DispatchResult = { context: [], block: [], quiet: true, stop: [], notice: [], given: [] };
	const contexts: ModuleContext[] = [];
	const backgrounds: ModuleBackground[] = [];
	const { modules, unknown } = activeModules(registry, context);
	if (unknown.length) result.notice.push(`kalfa: kalfa.yaml or the machine settings name unknown Module(s): ${unknown.join(', ')}; check \`kalfa setup doctor\``);
	// At each session start, not with every event: the list is the Operator's to change when it suits them.
	if (event.name === 'session.start' && !event.subagent) {
		const notice = listNotice([machineList(context.settings), projectList(context.project)], (name) => registry.get(name)?.kind === 'core');
		if (notice) result.notice.push(`kalfa: ${notice}`);
	}
	// A subagent shares the session id but not the conversation: it neither takes nor sets a wake.
	const root = event.subagent ? undefined : context.project?.root;
	const wakes = root ? takeWake(root, event.name, event.sessionId) : undefined;

	for (const module of modules) {
		const handler = module.handlers[event.name];
		if (!handler || !handlesEvent(module, event.name, context)) continue;
		try {
			const wake = wakes?.[module.name];
			const out = await handler(event, wake ? { ...context, wake } : context);
			if (out?.context) contexts.push({ module: module.name, context: out.context, gives: out.gives });
			if (out?.notice) result.notice.push(out.notice);
			if (out?.block && BLOCKING_EVENTS.has(event.name)) {
				result.block.push(out.block);
				result.quiet &&= out.quiet === true;
			}
			if (out?.stop && STOPPING_EVENTS.has(event.name)) result.stop.push(out.stop);
			if (out?.wake && root) writeWake(root, event, module.name, out.wake);
			if (out?.background) backgrounds.push({ module: module.name, background: out.background });
		} catch (error) {
			const message = `kalfa: Module ${module.name} failed on ${event.name}: ${(error as Error).message}`;
			if (module.failClosed?.includes(event.name) && BLOCKING_EVENTS.has(event.name)) {
				result.block.push(`${message} (the action is stopped because this guard could not run)`);
				result.quiet = false;
			} else result.notice.push(message);
		}
	}
	if (!result.block.length) result.quiet = false;
	const { texts, cut } = fitContext(contexts, context.contextCap);
	result.context = texts;
	if (cut) result.cut = cut;
	const reads = !result.block.length && !result.stop.length;
	for (const background of reads ? backgrounds : []) addBackground(result, event, background, context.contextCap);
	return result;
}

interface ModuleBackground {
	module: string;
	background: (room: number) => Background | undefined;
}

/** Adds a Module's background context to `result`; a failure is a notice, as a handler's is. */
function addBackground(result: DispatchResult, event: CoreEvent, { module, background }: ModuleBackground, cap = Number.POSITIVE_INFINITY): void {
	try {
		const part = background(cap - contextText([...result.context, '']).length);
		if (part?.context) result.context.push(part.context);
		if (part?.notice) result.notice.push(part.notice);
		if (part?.given) result.given.push(part.given);
	} catch (error) {
		result.notice.push(`kalfa: Module ${module} failed on ${event.name}: ${(error as Error).message}`);
	}
}

/** Writes a wake a handler asked for; in a checkout that does not ignore `.kalfa/` there is no kalfa state to wake for, so none. */
function writeWake(root: string, event: CoreEvent, module: string, wake: NonNullable<HandlerResult['wake']>): void {
	if (isPrivateDirIgnored(root)) setWake(root, wake.event, event.sessionId, module, wake.data ?? {});
}
