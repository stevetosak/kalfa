// The rules at session start (ADR 0003): no session loses a rule. The layers
// are the Personal layer and the project's. Where kalfa install recorded the
// Personal layer's Instruction files, the session start writes them again from
// the Rule pack, so the next session has the current rules. A layer whose files
// are not there for this harness (no install yet, a new worktree with no build,
// a repository with no kalfa.yaml, a harness with no rule layout) gets its rules
// in the session report instead, with a note that says which command writes
// them. In a folder that no Agent owns, the rules of the Agent its session host
// names (ADR 0005) always load from the report, since no build writes them there.
// So do the rules of the Local home's own Personal layer (ADR 0004): the user's
// Instruction files load in every project, and these must not reach a Shared one.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, RuleLayout } from '../../adapters/adapter.ts';
import type { Capability } from '../capabilities.ts';
import { readInstallState, writeInstallState } from '../install.ts';
import { type Layer, layerTitle } from '../memory/home.ts';
import { commonPersonalLayer, personalLayers } from '../memory/homes.ts';
import { sessionContext } from '../memory/session-layers.ts';
import type { Project } from '../project.ts';
import { loadedRules, planRuleFiles, rulesReport, staleFiles } from './files.ts';
import { type PackRule, scanPack, SKILL_FILE } from './pack.ts';
import { applyUserRules, planUserRules } from './user-files.ts';

/** The rule layouts of the harness that raised the event. */
export interface RuleLayouts {
	user?: RuleLayout;
	project?: RuleLayout;
}

export interface RulesPart {
	context?: string;
	notice?: string;
	/** How many rules the report holds, for the Operator's summary line. */
	inReport: number;
	/** The folder of the layer whose rules that load always or by path the report holds, when it does. */
	told?: string;
}

/** The rules part of a whole session report. */
export interface SessionRules extends Omit<RulesPart, 'told'> {
	/** The folders of the layers whose rules that load always or by path it holds. */
	told: ReadonlySet<string>;
}

/**
 * Writes the Personal layer's Instruction files again when `kalfa install`
 * recorded them for `harness`; `true` when they are current after it.
 */
export function refreshUserRules(env: NodeJS.ProcessEnv, harness: string, layout: RuleLayout | undefined, capabilities: ReadonlySet<Capability>): boolean {
	if (!layout || !capabilities.has('instruction-file') || !env.HOME) return false;
	const state = readInstallState(env);
	const owned = state.harnesses[harness]?.rules;
	if (!owned) return false;
	const { problems, ...planned } = planUserRules(env, { layout, capabilities });
	const result = applyUserRules(env.HOME, layout, planned, owned, false);
	if (result.owned && JSON.stringify(result.owned) !== JSON.stringify(owned)) {
		state.harnesses[harness] = { ...state.harnesses[harness]!, rules: result.owned };
		writeInstallState(env, state);
	}
	return !problems.length && result.owned?.skills.length === planned.skills.length;
}

/** The same for every harness, after a change of the Personal layer's pack outside a session start: the ones whose files are current, and why another's were not written. */
export function refreshEachHarness(env: NodeJS.ProcessEnv, adapters: Iterable<Adapter>): { written: string[]; problems: string[] } {
	const written: string[] = [];
	const problems: string[] = [];
	for (const { name, user, capabilities } of adapters) {
		try {
			if (refreshUserRules(env, name, user?.rules, capabilities)) written.push(name);
		} catch (error) {
			problems.push(`${name}: the Personal layer's files were not written: ${(error as Error).message}`);
		}
	}
	return { written, problems };
}

function personalPart(env: NodeJS.ProcessEnv, harness: string, layout: RuleLayout | undefined, capabilities: ReadonlySet<Capability>): RulesPart {
	const layer = commonPersonalLayer(env);
	const { rules: pack, problems } = scanPack(layer);
	const notices = problems.map((p) => `kalfa: rules: left out: ${p}`);
	let current = false;
	try {
		current = refreshUserRules(env, harness, layout, capabilities);
	} catch (error) {
		notices.push(`kalfa: rules: the Personal layer's files were not written: ${(error as Error).message}`);
	}
	if (current || !pack.length) return { notice: notices.join('\n') || undefined, inReport: 0 };
	const rules = loadedRules(layer, pack, capabilities);
	notices.push("kalfa: the Personal layer's rules are in the session report; kalfa install writes them as files");
	return { context: rulesReport(rules, 'kalfa install writes them as files') || undefined, notice: notices.join('\n'), inReport: rules.always.length + rules.scoped.length, told: layer.dir };
}

/** Whether the files of the project layer's pack are in the repository as `kalfa build` writes them. */
function filesCurrent(root: string, layer: Layer, pack: readonly PackRule[], layout: RuleLayout, capabilities: ReadonlySet<Capability>): boolean {
	const planned = planRuleFiles(layer, pack, layout, capabilities);
	const stale = staleFiles(root, planned.files);
	return !stale.missing.length && !stale.changed.length && planned.skills.every((skill) => existsSync(join(root, skill.target, SKILL_FILE)));
}

/** The rules of the project's layer, which `kalfa build` writes into the repository. */
function projectPart(layer: Layer, project: Project, layout: RuleLayout | undefined, capabilities: ReadonlySet<Capability>): RulesPart {
	const { rules: pack, problems } = scanPack(layer);
	const notices = problems.map((p) => `kalfa: rules: left out: ${p}`);
	if (!pack.length || (layout && filesCurrent(project.root, layer, pack, layout, capabilities))) return { notice: notices.join('\n') || undefined, inReport: 0 };
	const rules = loadedRules(layer, pack, capabilities);
	notices.push(`kalfa: the rules of ${layerTitle(layer)} are in the session report; kalfa build writes them as files here`);
	return { context: rulesReport(rules, 'kalfa build writes them as files in this repository') || undefined, notice: notices.join('\n'), inReport: rules.always.length + rules.scoped.length, told: layer.dir };
}

/** The rules of an Agent that the session host named for a folder it does not own: the report is their normal way there, and no fault. */
function hostedPart(layer: Layer, capabilities: ReadonlySet<Capability>): RulesPart {
	const { rules: pack, problems } = scanPack(layer);
	const rules = loadedRules(layer, pack, capabilities);
	return {
		context: rulesReport(rules, 'no Agent of this folder, so no build writes them here') || undefined,
		notice: problems.map((p) => `kalfa: rules: left out: ${p}`).join('\n') || undefined,
		inReport: rules.always.length + rules.scoped.length,
		told: layer.dir,
	};
}

/** The rules of the Local home's own Personal layer: all in the report, a skill-form rule as the line that says when to read it. */
function localPersonalPart(layer: Layer, capabilities: ReadonlySet<Capability>): RulesPart {
	const { rules: pack, problems } = scanPack(layer);
	const rules = loadedRules(layer, pack, new Set([...capabilities].filter((capability) => capability !== 'skills')));
	return {
		context: rulesReport(rules, 'they hold in the Local projects of this machine and are in no file') || undefined,
		notice: problems.map((p) => `kalfa: rules: left out: ${p}`).join('\n') || undefined,
		inReport: rules.always.length + rules.scoped.length,
		told: layer.dir,
	};
}

/** The rules part of the session report: empty when every layer's rules load from their files. */
export function sessionRules(project: Project | undefined, env: NodeJS.ProcessEnv, harness: string, layouts: RuleLayouts, capabilities: ReadonlySet<Capability>): SessionRules {
	const { hostedLayer, projectLayer, place } = sessionContext(env, project);
	const localPersonal = personalLayers(place).find((layer) => layer.local);
	const parts = [
		personalPart(env, harness, layouts.user, capabilities),
		...(localPersonal ? [localPersonalPart(localPersonal, capabilities)] : []),
		...(hostedLayer ? [hostedPart(hostedLayer, capabilities)] : []),
		...(project && projectLayer ? [projectPart(projectLayer, project, layouts.project, capabilities)] : []),
	];
	const context = parts.map((p) => p.context).filter(Boolean).join('\n\n');
	const notice = parts.map((p) => p.notice).filter(Boolean).join('\n');
	return { context: context || undefined, notice: notice || undefined, inReport: parts.reduce((n, p) => n + p.inReport, 0), told: new Set(parts.flatMap((p) => p.told ?? [])) };
}
