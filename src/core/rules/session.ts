// The rules at session start (ADR 0003): no session loses a rule. The layers
// are the Personal layer and the project's. Where kalfa setup install recorded the
// Personal layer's Instruction files, the session start writes them again from
// the Rule pack, so the next session has the current rules. A layer whose files
// are not there for this harness (no install yet, a new worktree with no build,
// a repository with no kalfa.yaml, a harness with no rule layout) gets its rules
// in the session report instead, with a note that says which command writes
// them. In a folder that no Agent owns, the rules of the Agent its session host
// names (ADR 0005) always load from the report, since no build writes them there.
// So do the rules of the Local home's own Personal layer (ADR 0004): the user's
// Instruction files load in every project, and these must not reach a Shared one.
// A rule that names another machine loads here in no form. One that names this
// machine is in the Personal layer's files, which each machine writes for itself,
// and comes with the report when it is a project's, whose files name no machine.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Adapter, RuleLayout } from '../../adapters/adapter.ts';
import type { Capability } from '../capabilities.ts';
import { readInstallState, writeInstallState } from '../install.ts';
import { type Layer, layerTitle } from '../memory/home.ts';
import { commonPersonalLayer, personalLayers } from '../memory/homes.ts';
import { sessionContext } from '../memory/session-layers.ts';
import { holdsHere } from '../memory/on-machine.ts';
import type { Project } from '../project.ts';
import { loadedRules, planProjectFiles, rulesReport, staleFiles } from './files.ts';
import { type PackRule, type PackScan, scanPack, SKILL_FILE } from './pack.ts';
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
	/** Whether a rule was left out because it holds on another machine. */
	elsewhere: boolean;
}

/** The rules of the layer's pack that hold on this machine. */
function packHere(env: NodeJS.ProcessEnv, layer: Layer): PackScan & { elsewhere: boolean } {
	const { rules, problems } = scanPack(layer);
	const here = rules.filter(holdsHere(env));
	return { rules: here, problems, elsewhere: here.length < rules.length };
}

/** The rules in the form they load in where no file holds them: a skill-form rule is the line that says when to read it. */
const inNoFile = (layer: Layer, pack: readonly PackRule[], capabilities: ReadonlySet<Capability>) =>
	loadedRules(layer, pack, new Set([...capabilities].filter((capability) => capability !== 'skills')));

/**
 * Writes the Personal layer's Instruction files again when `kalfa setup install`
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
	const { rules: pack, problems, elsewhere } = packHere(env, layer);
	const notices = problems.map((p) => `kalfa: rules: left out: ${p}`);
	let current = false;
	try {
		current = refreshUserRules(env, harness, layout, capabilities);
	} catch (error) {
		notices.push(`kalfa: rules: the Personal layer's files were not written: ${(error as Error).message}`);
	}
	if (current || !pack.length) return { notice: notices.join('\n') || undefined, inReport: 0, elsewhere };
	const rules = loadedRules(layer, pack, capabilities);
	notices.push("kalfa: the Personal layer's rules are in the session report; kalfa setup install writes them as files");
	return { context: rulesReport(rules, 'kalfa setup install writes them as files') || undefined, notice: notices.join('\n'), inReport: rules.always.length + rules.scoped.length, elsewhere };
}

/** Whether the files of the project layer's pack are in the repository as `kalfa setup build` writes them. */
function filesCurrent(root: string, layer: Layer, pack: readonly PackRule[], layout: RuleLayout, capabilities: ReadonlySet<Capability>): boolean {
	const planned = planProjectFiles(layer, pack, layout, capabilities);
	const stale = staleFiles(root, planned.files);
	return !stale.missing.length && !stale.changed.length && planned.skills.every((skill) => existsSync(join(root, skill.target, SKILL_FILE)));
}

/** The rules of the project's layer: `kalfa setup build` writes them into the repository, but for the ones that hold on this machine only, whose normal way is the report. */
function projectPart(env: NodeJS.ProcessEnv, layer: Layer, project: Project, layout: RuleLayout | undefined, capabilities: ReadonlySet<Capability>): RulesPart {
	const { rules: pack, problems, elsewhere } = packHere(env, layer);
	const notices = problems.map((p) => `kalfa: rules: left out: ${p}`);
	const everywhere = pack.filter((rule) => rule.machine === undefined);
	const thisMachine = inNoFile(layer, pack.filter((rule) => rule.machine !== undefined), capabilities);
	const reports = [rulesReport(thisMachine, 'they hold on this machine only, so no build writes them')];
	let inReport = thisMachine.always.length + thisMachine.scoped.length;
	if (everywhere.length && !(layout && filesCurrent(project.root, layer, pack, layout, capabilities))) {
		const rules = loadedRules(layer, everywhere, capabilities);
		notices.push(`kalfa: the rules of ${layerTitle(layer)} are in the session report; kalfa setup build writes them as files here`);
		reports.unshift(rulesReport(rules, 'kalfa setup build writes them as files in this repository'));
		inReport += rules.always.length + rules.scoped.length;
	}
	return { context: reports.filter(Boolean).join('\n\n') || undefined, notice: notices.join('\n') || undefined, inReport, elsewhere };
}

/** The rules of an Agent that the session host named for a folder it does not own: the report is their normal way there, and no fault. */
function hostedPart(env: NodeJS.ProcessEnv, layer: Layer, capabilities: ReadonlySet<Capability>): RulesPart {
	const { rules: pack, problems, elsewhere } = packHere(env, layer);
	const rules = loadedRules(layer, pack, capabilities);
	return {
		context: rulesReport(rules, 'no Agent of this folder, so no build writes them here') || undefined,
		notice: problems.map((p) => `kalfa: rules: left out: ${p}`).join('\n') || undefined,
		inReport: rules.always.length + rules.scoped.length,
		elsewhere,
	};
}

/** The rules of the Local home's own Personal layer: all in the report. */
function localPersonalPart(env: NodeJS.ProcessEnv, layer: Layer, capabilities: ReadonlySet<Capability>): RulesPart {
	const { rules: pack, problems, elsewhere } = packHere(env, layer);
	const rules = inNoFile(layer, pack, capabilities);
	return {
		context: rulesReport(rules, 'they hold in the Local projects of this machine and are in no file') || undefined,
		notice: problems.map((p) => `kalfa: rules: left out: ${p}`).join('\n') || undefined,
		inReport: rules.always.length + rules.scoped.length,
		elsewhere,
	};
}

/** The rules part of the session report: empty when every layer's rules load from their files. */
export function sessionRules(project: Project | undefined, env: NodeJS.ProcessEnv, harness: string, layouts: RuleLayouts, capabilities: ReadonlySet<Capability>): RulesPart {
	const { hostedLayer, projectLayer, place } = sessionContext(env, project);
	const localPersonal = personalLayers(place).find((layer) => layer.local);
	const parts = [
		personalPart(env, harness, layouts.user, capabilities),
		...(localPersonal ? [localPersonalPart(env, localPersonal, capabilities)] : []),
		...(hostedLayer ? [hostedPart(env, hostedLayer, capabilities)] : []),
		...(project && projectLayer ? [projectPart(env, projectLayer, project, layouts.project, capabilities)] : []),
	];
	const context = parts.map((p) => p.context).filter(Boolean).join('\n\n');
	const notice = parts.map((p) => p.notice).filter(Boolean).join('\n');
	return { context: context || undefined, notice: notice || undefined, inReport: parts.reduce((n, p) => n + p.inReport, 0), elsewhere: parts.some((p) => p.elsewhere) };
}
