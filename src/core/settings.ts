// The machine settings: the operator's own choices for this machine, never
// committed. Sections add their fields as they need them.
import { join } from 'node:path';
import { z } from 'zod';
import { machineConfigDir } from './machine-paths.ts';
import { moduleList, moduleName, moduleNames } from './project.ts';
import { syncListProblems } from './sync-list.ts';
import { readVersioned, type VersionedFormat } from './versioned-file.ts';

/** A Memory layer's budget for Standing memory: rules by count, index lines by bytes. */
const layerBudget = z.strictObject({
	rules: z.int().positive(),
	'index-bytes': z.int().positive(),
});

const memorySettings = z.strictObject({
	personal: layerBudget.partial().optional(),
	project: layerBudget.partial().optional(),
	/** The longest rule (summary and body), in characters: a rule is short and exact. */
	'rule-chars': z.int().positive().optional(),
	/** The most characters a layer's Root Hub takes in the session report, its heading included; a longer one loads cut. */
	'root-hub-chars': z.int().min(200, 'a Root Hub limit under 200 characters cannot hold its heading and the pointer line').optional(),
});

/** A machine's name: part of file names and of git refs, so short and plain. */
export const MACHINE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
export const MACHINE_NAME_FORM = "a machine's name has lower-case letters, digits and dashes, at most 40";
/** A machine's name where a file holds one. */
export const machineField = z.string().regex(MACHINE_NAME, MACHINE_NAME_FORM);

const settingsSchema = z.strictObject({
	schema: z.literal(1),
	/** This machine's name, which its records carry (machine-name.ts); left out, it is the first label of the hostname. */
	machine: machineField.optional(),
	/**
	 * The projects whose memory is in the Shared home, as patterns over project
	 * keys (sync-list.ts, ADR 0004). Left out, this machine has one Memory home.
	 */
	'sync-list': z
		.array(z.string())
		.superRefine((list, ctx) => {
			for (const message of syncListProblems(list)) ctx.addIssue({ code: 'custom', message });
		})
		.optional(),
	/**
	 * The Operator's own Modules: they run in every session on this machine,
	 * in every repository and outside one. A repository's `kalfa.yaml` adds
	 * its Modules on top; personal ones (the meter) belong here, not there.
	 */
	modules: moduleList,
	/** The default Modules (listed-modules.ts) that the Operator turned off here. `modules` wins over a name in both. */
	'modules-off': moduleNames.optional(),
	/** The Standing memory budgets; each value left out takes its default. */
	memory: memorySettings.optional(),
	/** The Recap at session start (Core). */
	recap: z
		.strictObject({
			/** After this many days without activity in a repository, a new session starts with the Recap instead of the open Tasks. */
			'after-days': z.int().positive().optional(),
		})
		.optional(),
	/**
	 * Per Module, the Operator's own settings on this machine. Each Module
	 * checks its part; a key in `kalfa.yaml` overrides the same key here.
	 */
	settings: z.record(moduleName, z.unknown()).optional(),
	/**
	 * More Module folders, after the package's own: a Module that is not
	 * generic lives in its own repository. A Module name in two folders is refused.
	 */
	'module-dirs': z
		.array(z.string().refine((dir) => dir.startsWith('/') || dir.startsWith('~/'), 'a Module folder is an absolute path or starts with ~/'))
		.optional(),
});

export type Settings = z.infer<typeof settingsSchema>;

export const settingsFormat: VersionedFormat<Settings> = {
	name: 'machine settings',
	current: 1,
	schema: settingsSchema,
};

export const DEFAULT_SETTINGS: Settings = { schema: 1, modules: [] };

export function settingsPath(env: NodeJS.ProcessEnv = process.env): string {
	return join(machineConfigDir(env), 'config.yaml');
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
	return readVersioned(settingsPath(env), settingsFormat) ?? DEFAULT_SETTINGS;
}

export type LayerBudget = z.infer<typeof layerBudget>;

export interface MemoryBudgets {
	personal: LayerBudget;
	project: LayerBudget;
	ruleChars: number;
	rootHubChars: number;
}

/**
 * The rule count limits how many instructions load; the index bytes limit
 * what the Loaded index lines cost in context. Neither ever refuses a write:
 * a record past the bytes is Stored, not lost (ADR 0002, amendment 2026-11-08).
 * A layer with a Root Hub loads no index lines; the Root Hub limit takes the
 * budget's place there (ADR 0003).
 */
export const DEFAULT_MEMORY_BUDGETS: MemoryBudgets = {
	personal: { rules: 25, 'index-bytes': 4096 },
	project: { rules: 15, 'index-bytes': 8192 },
	ruleChars: 600,
	rootHubChars: 1500,
};

export function memoryBudgets(settings: Settings): MemoryBudgets {
	const memory = settings.memory ?? {};
	return {
		personal: { ...DEFAULT_MEMORY_BUDGETS.personal, ...memory.personal },
		project: { ...DEFAULT_MEMORY_BUDGETS.project, ...memory.project },
		ruleChars: memory['rule-chars'] ?? DEFAULT_MEMORY_BUDGETS.ruleChars,
		rootHubChars: memory['root-hub-chars'] ?? DEFAULT_MEMORY_BUDGETS.rootHubChars,
	};
}

/** Days without activity before a session start shows the Recap. */
export const DEFAULT_RECAP_AFTER_DAYS = 2;

export const recapAfterDays = (settings: Settings): number => settings.recap?.['after-days'] ?? DEFAULT_RECAP_AFTER_DAYS;
