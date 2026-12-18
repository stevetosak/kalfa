// `kalfa setup build`: writes the enabled Modules' files and the rules of the project
// layer (its Rule pack, ADR 0003) into a repository in the form each harness
// reads, and nothing else. `.kalfa/build.yaml` records every
// file and approval entry kalfa wrote, with a hash, so a later build removes
// what a Module no longer produces and never overwrites or removes a file
// kalfa did not write or the Operator changed by hand. Every target must be
// ignored by git: the repositories are public, and generated files are not
// committed.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { z } from 'zod';
import type { ProjectFiles } from '../adapters/adapter.ts';
import { mergeApprovals, noApprovals, planApprovals } from './approvals.ts';
import { KalfaError } from './errors.ts';
import { APPROVAL_KINDS, type Approvals, type ModuleSource, type Rule } from './module-source.ts';
import { PRIVATE_DIR, privateDir } from './private-dir.ts';
import type { PlannedRules } from './rules/files.ts';
import { readVersioned, type VersionedFormat } from './versioned-file.ts';

const entries = z.array(z.string()).default([]);

const harnessState = z.strictObject({
	/** Path → sha256 of what kalfa wrote. */
	files: z.record(z.string(), z.string()).default({}),
	/** The approval entries kalfa added; the Operator's own entries are never listed. */
	approvals: z.strictObject({ allow: entries, ask: entries, deny: entries }).default({ allow: [], ask: [], deny: [] }),
});

export type HarnessState = z.infer<typeof harnessState>;

const pinState = z.strictObject({ source: z.string(), path: z.string(), commit: z.string(), sha256: z.string() });

export type PinState = z.infer<typeof pinState>;

const buildStateSchema = z.strictObject({
	schema: z.literal(1),
	harnesses: z.record(z.string(), harnessState).default({}),
	/** Third-party skills by name: the pin and the upstream hash, before the Overlay. */
	pins: z.record(z.string(), pinState).default({}),
});

export type BuildState = z.infer<typeof buildStateSchema>;

const buildStateFormat: VersionedFormat<BuildState> = { name: 'build.yaml', current: 1, schema: buildStateSchema };

export const buildStatePath = (root: string) => join(root, PRIVATE_DIR, 'build.yaml');

export const readBuildState = (root: string): BuildState => readVersioned(buildStatePath(root), buildStateFormat) ?? { schema: 1, harnesses: {}, pins: {} };

export function writeBuildState(root: string, state: BuildState): void {
	privateDir(root);
	writeFileSync(buildStatePath(root), `${JSON.stringify(state, null, 2)}\n`);
}

/** A skill ready to install: its name and its files by relative path. */
export interface SkillBundle {
	name: string;
	files: Map<string, Buffer>;
}

/** Every file under `dir`, by path relative to it. */
export function readTree(dir: string): Map<string, Buffer> {
	const files = new Map<string, Buffer>();
	for (const entry of (readdirSync(dir, { recursive: true }) as string[]).sort()) {
		const path = join(dir, entry);
		if (statSync(path).isFile()) files.set(entry.split('\\').join('/'), readFileSync(path));
	}
	return files;
}

export interface PlannedHarness {
	files: Map<string, Buffer>;
	/** In the harness's form. */
	approvals: Approvals;
}

/** The rules of the project layer for one harness, and how a message about two writers of one file names the layer. */
export interface LayerFiles {
	owner: string;
	planned: PlannedRules;
}

/**
 * What the Modules and the project layer's rules produce for one harness.
 * `skills` gives each Module's skill bundles; a skill-form rule is copied from
 * its Rule pack like a Module's skill.
 */
export function planHarness(sources: ModuleSource[], project: ProjectFiles, skills: (source: ModuleSource) => SkillBundle[], rules?: LayerFiles): PlannedHarness {
	const files = new Map<string, Buffer>();
	const owner = new Map<string, string>();
	const add = (path: string, content: Buffer, module: string) => {
		const other = owner.get(path);
		if (other) throw new KalfaError(`${other} and ${module} both write ${path}`);
		owner.set(path, module);
		files.set(path, content);
	};
	for (const source of sources) {
		const module = `the Module ${source.name}`;
		for (const skill of skills(source)) {
			for (const [path, content] of skill.files) add(`${project.skillDir(skill.name)}/${path}`, content, module);
		}
		for (const rule of source.rules) {
			const { path, text } = project.rule(source.name, rule);
			add(path, Buffer.from(text), module);
		}
	}
	if (rules) {
		for (const [path, text] of rules.planned.files) add(path, Buffer.from(text), rules.owner);
		for (const skill of rules.planned.skills) {
			for (const [path, content] of readTree(skill.source)) add(`${skill.target}/${path}`, content, rules.owner);
		}
	}
	return { files, approvals: planApprovals(sources, project.approvals) };
}

const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');

function hashOf(path: string): string | undefined {
	return existsSync(path) ? sha256(readFileSync(path)) : undefined;
}

/** The paths git does not ignore (a tracked file counts as not ignored). */
export function notIgnored(root: string, paths: string[]): string[] {
	if (!paths.length) return [];
	const check = spawnSync('git', ['check-ignore', '--stdin', '-z'], { cwd: root, input: paths.join('\0'), encoding: 'utf8' });
	if (check.status !== 0 && check.status !== 1) throw new KalfaError(`${root}: git check-ignore failed: ${check.stderr.trim() || check.status}`);
	const ignored = new Set(check.stdout.split('\0').filter(Boolean));
	return paths.filter((path) => !ignored.has(path));
}

/** A core Module as far as it fits in one repository for one harness, and the paths that were left out. */
export interface FittedCore {
	source: ModuleSource;
	skills: SkillBundle[];
	left: string[];
}

/**
 * Nobody turned a core Module on in this repository, so it stops no build there:
 * a skill, a rule or the approvals whose file git does not ignore are left out,
 * where the same file of an optional Module is refused.
 */
export function fitCore(root: string, project: ProjectFiles, source: ModuleSource, skills: SkillBundle[]): FittedCore {
	const skillPaths = (skill: SkillBundle) => [...skill.files.keys()].map((path) => `${project.skillDir(skill.name)}/${path}`);
	const rulePath = (rule: Rule) => project.rule(source.name, rule).path;
	const hasCommands = APPROVAL_KINDS.some((kind) => source.manifest.commands[kind].length);
	const seen = new Set(notIgnored(root, [...skills.flatMap(skillPaths), ...source.rules.map(rulePath), ...(hasCommands ? [project.approvals.path] : [])]));
	const isSeen = (skill: SkillBundle) => skillPaths(skill).some((path) => seen.has(path));
	const commands = seen.has(project.approvals.path) ? noApprovals() : source.manifest.commands;
	return {
		source: { ...source, manifest: { ...source.manifest, commands }, rules: source.rules.filter((rule) => !seen.has(rulePath(rule))) },
		skills: skills.filter((skill) => !isSeen(skill)),
		left: [
			...skills.filter(isSeen).map((skill) => `${project.skillDir(skill.name)}/`),
			...source.rules.map(rulePath).filter((path) => seen.has(path)),
			...(seen.has(project.approvals.path) ? [project.approvals.path] : []),
		],
	};
}

export interface BuildOptions {
	dryRun?: boolean;
	/** Overwrite files kalfa wrote that were changed by hand since. */
	force?: boolean;
}

export interface HarnessResult {
	/** One line per change, for the Operator. */
	report: string[];
	state: HarnessState;
}

function readApprovalFile(root: string, path: string, problems: string[]): Record<string, unknown> {
	const file = join(root, path);
	if (!existsSync(file)) return {};
	try {
		const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
		if (typeof data === 'object' && data !== null && !Array.isArray(data)) return data as Record<string, unknown>;
	} catch {
		// reported below
	}
	problems.push(`${path}: not a JSON object; kalfa cannot merge its approvals`);
	return {};
}

/**
 * Brings one harness's files in `root` to `planned`. Checks everything first
 * and writes nothing when a check fails.
 */
export function applyHarness(root: string, project: ProjectFiles, planned: PlannedHarness, previous: HarnessState | undefined, options: BuildOptions = {}): HarnessResult {
	const problems: string[] = [];
	const report: string[] = [];
	const owned = previous?.files ?? {};
	const writes: string[] = [];
	const removals: string[] = [];
	let unchanged = 0;

	for (const [path, content] of planned.files) {
		const current = hashOf(join(root, path));
		if (current === undefined) writes.push(path);
		else if (current === sha256(content)) unchanged++;
		else if (owned[path] === undefined) problems.push(`${path}: exists and kalfa did not write it; move it away or remove it`);
		else if (owned[path] !== current && !options.force) problems.push(`${path}: changed by hand since the last build; --force overwrites it`);
		else writes.push(path);
	}
	for (const [path, hash] of Object.entries(owned)) {
		if (planned.files.has(path)) continue;
		const current = hashOf(join(root, path));
		if (current === hash) removals.push(path);
		else if (current !== undefined) report.push(`keep ${path} (no Module writes it any more, but it was changed by hand)`);
	}

	// Approvals: add what the Modules want, remove only what kalfa added before.
	const approvalPath = project.approvals.path;
	const before = readApprovalFile(root, approvalPath, problems);
	const merged = mergeApprovals(before, project.approvals, planned.approvals, previous?.approvals);
	const { after, owned: ownedApprovals } = merged;
	report.push(...merged.report);
	const approvalsChange = after !== before;

	const targets = [...planned.files.keys(), ...(approvalsChange ? [approvalPath] : [])];
	for (const path of notIgnored(root, targets)) problems.push(`${path}: git does not ignore it; kalfa writes only ignored files`);
	if (problems.length) throw new KalfaError(`kalfa setup build changed nothing:\n${problems.map((p) => `- ${p}`).join('\n')}`);

	for (const path of writes) report.push(`write ${path}`);
	for (const path of removals) report.push(`remove ${path}`);
	if (unchanged) report.push(`${unchanged} file(s) unchanged`);

	if (!options.dryRun) {
		for (const path of writes) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), planned.files.get(path)!);
		}
		for (const path of removals) {
			rmSync(join(root, path));
			removeEmptyParents(root, dirname(join(root, path)));
		}
		if (approvalsChange && !Object.keys(after).length) {
			// Nothing but kalfa's entries were in it: the file goes, as if kalfa had never run.
			rmSync(join(root, approvalPath), { force: true });
			removeEmptyParents(root, dirname(join(root, approvalPath)));
		} else if (approvalsChange) {
			mkdirSync(dirname(join(root, approvalPath)), { recursive: true });
			writeFileSync(join(root, approvalPath), `${JSON.stringify(after, null, 2)}\n`);
		}
	}

	const files = Object.fromEntries([...planned.files].map(([path, content]) => [path, sha256(content)]));
	return { report, state: { files, approvals: ownedApprovals } };
}

function removeEmptyParents(root: string, dir: string): void {
	for (let at = dir; relative(root, at) && !relative(root, at).startsWith('..'); at = dirname(at)) {
		if (readdirSync(at).length) return;
		rmdirSync(at);
	}
}
