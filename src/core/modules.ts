// A Module's code side: its handlers per Core event. Its declarative side
// (skills, rules, Capabilities, pins) is `module.yaml`, read by `kalfa setup build`.
import type { z } from 'zod';
import type { Capability } from './capabilities.ts';
import { KalfaError } from './errors.ts';
import type { CoreEvent, CoreEventName, HandlerResult } from './events.ts';
import type { HomeSync } from './home-sync.ts';
import { currentNames, defaultsOn } from './listed-modules.ts';
import { isCoreModule, type ModuleKind } from './module-source.ts';
import { modulesRoot } from './package-root.ts';
import type { Project } from './project.ts';
import type { RuleLayouts } from './rules/session.ts';
import type { Settings } from './settings.ts';
import type { UsageSource } from './usage.ts';

export interface HandlerContext {
	project: Project | undefined;
	settings: Settings;
	env: NodeJS.ProcessEnv;
	/** The Capabilities of the Adapter that raised the event. */
	capabilities: ReadonlySet<Capability>;
	/** The token use of the session, from an Adapter with the `usage` Capability. */
	usage?: UsageSource;
	/** The Adapter's cap on one hook's context (`Adapter.contextCap`); none for an event a command raises, whose output is no hook's. */
	contextCap?: number;
	/** Where the Adapter writes the layers' rules (`UserFiles.rules`, `ProjectFiles.rules`). */
	rules?: RuleLayouts;
	/** The sync of the Shared home on a machine that has one, for a session start (home-sync.ts). */
	homeSync?: () => Promise<HomeSync | undefined>;
	/** On an event this Module asked a wake for in this session (`HandlerResult.wake`): the data it left. */
	wake?: Readonly<Record<string, string>>;
}

/** What decides whether a handler runs here: the project and the machine settings, nothing from the event. */
export type GateContext = Pick<HandlerContext, 'project' | 'settings'>;

export type Handler = (event: CoreEvent, context: HandlerContext) => Promise<HandlerResult | undefined> | HandlerResult | undefined;

export interface ModuleDefinition {
	name: string;
	/** As in its `module.yaml`; the Dispatcher runs a core Module everywhere without a read of that file. */
	kind?: ModuleKind;
	handlers: Partial<Record<CoreEventName, Handler>>;
	/**
	 * Events whose handler failure stops the action instead of letting it pass
	 * with a notice (a guard that cannot run must not wave a push through).
	 */
	failClosed?: CoreEventName[];
	/**
	 * Per event, a POSIX extended regex over the raw hook payload: the shim
	 * starts Node for this Module only on a match. It must match every payload
	 * the handler acts on, but for a prompt while a result waits for the session,
	 * which starts Node anyway (waiting-results.ts); no filter means every payload.
	 */
	filters?: Partial<Record<CoreEventName, string>>;
	/**
	 * Per event, the context size (tokens) from which the shim also starts Node
	 * for this Module, as the Adapter's context probe measures it. With a
	 * filter, either one is enough.
	 */
	minContext?: Partial<Record<CoreEventName, number>>;
	/**
	 * Events whose handler acts only on a wake (`core/wake.ts`): the shim does
	 * not start Node for them on its own, only when the session's wake marker
	 * exists. Per event `true`, or a gate that says whether it is so here (a
	 * setting can make the handler act on every event).
	 */
	wakeOnly?: Partial<Record<CoreEventName, true | ((context: GateContext) => boolean)>>;
	/**
	 * Per event, whether the handler runs here at all (a setting turns it on).
	 * When it says no, the shim does not start Node for this Module and the
	 * Dispatcher skips the handler, so a feature that is off costs nothing.
	 */
	when?: Partial<Record<CoreEventName, (context: GateContext) => boolean>>;
	/** For a Module that does nothing before it has settings of its own: whether it has them, and the command that makes them. */
	setup?: { command: string; isDone: (machine: Settings) => boolean };
	/** The schema of the Module's part of `settings:` in `kalfa.yaml`. */
	settings?: z.ZodType;
}

const settingsObject = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/**
 * The Module's settings, checked against its schema (defaults filled in): the
 * machine settings' part, then `kalfa.yaml`'s part over it, key by key.
 */
export function moduleSettings<S extends z.ZodType>(module: ModuleDefinition & { settings: S }, project: Project | undefined, machine?: Settings): z.infer<S> {
	const merged = { ...settingsObject(machine?.settings?.[module.name]), ...settingsObject(project?.file?.settings[module.name]) };
	const result = module.settings.safeParse(merged);
	if (!result.success) throw new KalfaError(`settings.${module.name} (kalfa.yaml or the machine settings): ${result.error.issues.map((i) => `${i.path.join('.') || '(top)'}: ${i.message}`).join('; ')}`);
	return result.data;
}

/**
 * The Module has a handler for the event that runs here. A gate that fails
 * (a broken setting) counts as yes, so the handler runs and reports the error.
 */
export function handlesEvent(module: ModuleDefinition, name: CoreEventName, context: GateContext | undefined): boolean {
	if (!module.handlers[name]) return false;
	const gate = module.when?.[name];
	if (!gate || !context) return true;
	try {
		return gate(context);
	} catch {
		return true;
	}
}

/**
 * The Module's handler for the event acts only on a wake here. A gate with no
 * context, or one that fails (a broken setting), counts as no, so the shim
 * starts Node and the handler reports the error.
 */
export function isWakeOnly(module: ModuleDefinition, name: CoreEventName, context: GateContext | undefined): boolean {
	const entry = module.wakeOnly?.[name];
	if (entry === undefined || entry === true) return entry === true;
	if (!context) return false;
	try {
		return entry(context);
	} catch {
		return false;
	}
}

/** What turns a Module on: that it is a core Module, the machine settings (in every repository), that it is a default Module which they do not turn off, or the project file. */
export type ModuleSwitch = 'core' | 'machine' | 'default' | 'project';

/** What turns the Module on here, also by a name of it that is gone; `core` is not looked at. */
export function moduleSwitches(name: string, project: Project | undefined, machine: Settings): ModuleSwitch[] {
	const switches: ModuleSwitch[] = [];
	if (currentNames(machine.modules).includes(name)) switches.push('machine');
	else if (defaultsOn(machine).includes(name)) switches.push('default');
	if (currentNames(project?.file?.modules ?? []).includes(name)) switches.push('project');
	return switches;
}

/** The Module runs here: the machine settings, the defaults or the project file turn it on, or it is a core Module. */
export function isModuleOn(name: string, project: Project | undefined, machine: Settings, env: NodeJS.ProcessEnv): boolean {
	return moduleSwitches(name, project, machine).length > 0 || isCoreModule(modulesRoot(env), name);
}

/** The Core's own handlers; they run in every repository, before those of every Module. */
export const CORE_MODULE = 'core';
