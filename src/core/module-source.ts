// A Module's declarative side: the folder `<name>/` in one of the Module
// folders (the kalfa package's `modules/`, then the machine's `module-dirs`). Skills (`skills/<skill>/SKILL.md`) and rules (`rules/<rule>.md`)
// are found from the folder; `module.yaml` names only what the folder cannot
// say: its kind (a core Module is always on), the Capabilities the Module needs, its command approvals and its pinned
// third-party skills with their Overlays.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { CAPABILITIES, type Capability } from './capabilities.ts';
import { KalfaError } from './errors.ts';
import { currentNames, defaultsOn } from './listed-modules.ts';
import type { Settings } from './settings.ts';
import { readVersioned, type VersionedFormat } from './versioned-file.ts';

export const MODULE_FILE = 'module.yaml';

const name = z.string().regex(/^[a-z][a-z0-9-]*$/, 'a name is lower-case letters, digits and dashes');
const patterns = z.array(z.string().min(1)).default([]);

export const APPROVAL_KINDS = ['allow', 'ask', 'deny'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export type Approvals = Record<ApprovalKind, string[]>;

const thirdPartySkill = z.strictObject({
	/** The skill's name where it is installed. */
	name,
	/** A git URL. */
	source: z.string().min(1),
	/** The skill folder inside the source repository. */
	path: z
		.string()
		.min(1)
		.refine((path) => !path.startsWith('/') && !path.split('/').includes('..'), 'the skill path stays inside the source repository'),
	commit: z.string().regex(/^[0-9a-f]{40}$/, 'pin a full 40-character commit'),
	/** A Markdown file in the Module folder that is appended to the skill. */
	overlay: z.string().min(1).optional(),
});

export type ThirdPartySkill = z.infer<typeof thirdPartySkill>;

/** A core Module is on in every repository, and no list names it; an optional one is on where a list does (ADR 0006). */
export const MODULE_KINDS = ['core', 'optional'] as const;
export type ModuleKind = (typeof MODULE_KINDS)[number];

const manifestSchema = z.strictObject({
	schema: z.literal(1),
	kind: z.enum(MODULE_KINDS).default('optional'),
	description: z.string().min(1),
	/** One line of at most 80 characters, for a Module that has no commands: the others have theirs in the tree of commands. */
	summary: z.string().min(1).max(80).optional(),
	/** Whether kalfa recommends to turn the Module on for the whole machine, and why, for a person who sets it up. A core or a default Module is on already and has none. */
	advice: z.strictObject({ recommended: z.boolean(), why: z.string().min(1).max(120) }).optional(),
	/** What the Module does on a harness without each Capability; `kalfa setup doctor` lists it. */
	needs: z
		.array(z.strictObject({ capability: z.enum(Object.keys(CAPABILITIES) as [Capability, ...Capability[]]), without: z.string().min(1) }))
		.default([]),
	/** Shell command patterns; each Adapter writes them in its harness's own form. */
	commands: z.strictObject({ allow: patterns, ask: patterns, deny: patterns }).default({ allow: [], ask: [], deny: [] }),
	'third-party': z.array(thirdPartySkill).default([]),
});

export type ModuleManifest = z.infer<typeof manifestSchema>;

export const moduleManifestFormat: VersionedFormat<ModuleManifest> = { name: MODULE_FILE, current: 1, schema: manifestSchema };

export interface Rule {
	name: string;
	/** Globs the rule applies to; `undefined` loads it everywhere. */
	paths?: string[];
	body: string;
}

export interface ModuleSource {
	name: string;
	dir: string;
	manifest: ModuleManifest;
	/** Own skills: name and folder. */
	skills: { name: string; dir: string }[];
	rules: Rule[];
}

/** What the frontmatter of a Module's rule can hold; a rule of a layer's pack can name a machine too (rules/pack.ts). */
export const ruleHeader = z.strictObject({ paths: z.array(z.string().min(1)).min(1).optional() });
const FRONTMATTER = /^---\n([\s\S]*?)\n---\n?/;

/** The frontmatter of a rule file, checked, and the text after it; no header when the file has none. */
export function readRuleFile<Shape extends z.ZodRawShape>(text: string, path: string, schema: z.ZodObject<Shape>): { header?: z.infer<z.ZodObject<Shape>>; body: string } {
	const normal = text.replace(/\r\n/g, '\n');
	const match = FRONTMATTER.exec(normal);
	if (!match) return { body: normal };
	let raw: unknown;
	try {
		raw = parse(match[1]!);
	} catch (error) {
		throw new KalfaError(`${path}: the frontmatter is not valid YAML: ${(error as Error).message}`);
	}
	const header = schema.safeParse(raw ?? {});
	if (!header.success) throw new KalfaError(`${path}: a rule's frontmatter holds only ${Object.keys(schema.shape).map((key) => `\`${key}:\``).join(' and ')}:\n${z.prettifyError(header.error)}`);
	return { header: header.data, body: normal.slice(match[0].length) };
}

export function parseRule(text: string, ruleName: string, path: string): Rule {
	const { header, body } = readRuleFile(text, path, ruleHeader);
	return { name: ruleName, ...(header && { paths: header.paths }), body };
}

const subdirs = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((entry) => statSync(join(dir, entry)).isDirectory()).sort() : []);
const markdownFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((entry) => entry.endsWith('.md')).sort() : []);

/** The names of the Modules in `dirs` (each has a `module.yaml`), sorted, each once. */
export function moduleFolders(dirs: readonly string[]): string[] {
	const names = dirs.flatMap((root) => subdirs(root).filter((entry) => existsSync(join(root, entry, MODULE_FILE))));
	return [...new Set(names)].sort();
}

/** Whether the Module folder `root` of the package holds `moduleName` as a core Module. A Module that cannot be read is none: who loads it reports why. */
export function isCoreModule(root: string, moduleName: string): boolean {
	try {
		return readVersioned(join(root, moduleName, MODULE_FILE), moduleManifestFormat)?.kind === 'core';
	} catch (error) {
		if (error instanceof KalfaError) return false;
		throw error;
	}
}

/** Whether a Module is a core one of the package's own folder, the first of `dirs`. */
export const coreIn = (dirs: readonly string[]) => (name: string): boolean => dirs[0] !== undefined && isCoreModule(dirs[0], name);

/** The Modules that are on where a list names `listed`: the core ones, then those, each once. `dirs` starts with the package's own folder. */
export function modulesOn(dirs: readonly string[], listed: readonly string[]): string[] {
	const core = moduleFolders(dirs.slice(0, 1)).filter(coreIn(dirs));
	return [...new Set([...core, ...currentNames(listed)])];
}

/** The Modules that are on in every repository of this machine: as `modulesOn`, with the default ones that `dirs` holds. */
export function machineModulesOn(dirs: readonly string[], machine: Settings): string[] {
	const held = moduleFolders(dirs);
	return modulesOn(dirs, [...machine.modules, ...defaultsOn(machine).filter((name) => held.includes(name))]);
}

/** The Module `moduleName` from the one folder in `dirs` that holds it, checked. */
export function loadModuleSource(dirs: readonly string[], moduleName: string): ModuleSource {
	const homes = [...new Set(dirs)].filter((root) => existsSync(join(root, moduleName, MODULE_FILE)));
	if (homes.length > 1) throw new KalfaError(`Module '${moduleName}' is in more than one Module folder (${homes.join(', ')}); keep one`);
	if (!homes.length) throw new KalfaError(`unknown Module '${moduleName}' (no ${join(moduleName, MODULE_FILE)} in ${dirs.join(', ')})`);
	const dir = join(homes[0]!, moduleName);
	const manifest = readVersioned(join(dir, MODULE_FILE), moduleManifestFormat)!;
	// Nobody could turn off a core Module from elsewhere.
	if (manifest.kind === 'core' && homes[0] !== dirs[0]) throw new KalfaError(`Module '${moduleName}' in ${homes[0]} says kind: core, and only the Module folder of the kalfa package holds core Modules; take the line out`);

	const skills = subdirs(join(dir, 'skills')).map((skill) => ({ name: skill, dir: join(dir, 'skills', skill) }));
	for (const skill of skills) {
		if (!name.safeParse(skill.name).success) throw new KalfaError(`${skill.dir}: a skill folder name is lower-case letters, digits and dashes`);
		if (!existsSync(join(skill.dir, 'SKILL.md'))) throw new KalfaError(`${skill.dir}: a skill folder needs SKILL.md`);
	}
	const names = [...skills.map((s) => s.name), ...manifest['third-party'].map((s) => s.name)];
	const twice = names.find((n, i) => names.indexOf(n) !== i);
	if (twice) throw new KalfaError(`Module ${moduleName}: the skill name '${twice}' is used twice`);
	for (const pin of manifest['third-party']) {
		if (pin.overlay && !existsSync(join(dir, pin.overlay))) throw new KalfaError(`Module ${moduleName}: overlay ${pin.overlay} does not exist`);
	}

	const rules = markdownFiles(join(dir, 'rules')).map((file) => {
		const path = join(dir, 'rules', file);
		return parseRule(readFileSync(path, 'utf8'), file.slice(0, -3), path);
	});
	return { name: moduleName, dir, manifest, skills, rules };
}
