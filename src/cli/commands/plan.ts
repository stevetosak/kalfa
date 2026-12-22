// `kalfa planner plan`: the Plans that the project file's `plans:` globs find. The
// session report shows the open ones; these commands serve a harness without
// that report, and `check` serves CI.
import { KalfaError } from '../../core/errors.ts';
import { findPlans, isOpenPlan, OPEN_STEPS_MAX, openAnywhere, type Plan, planLengthNotes, planStepProblems, planSummary, type PlanStep, STEP_WORDS_MAX } from '../../core/plans.ts';
import { PROJECT_FILE, type Project } from '../../core/project.ts';
import { commandGroup, parseCommandArgs, type Run, UsageError } from '../command.ts';
import { jsonOption, planDetailJson, planJson, printJson } from '../json.ts';
import { requireProject } from '../project.ts';

function plansOf(project: Project): ReturnType<typeof findPlans> {
	const globs = project.file?.plans ?? [];
	if (!globs.length) throw new KalfaError(`no Plans: list their globs under 'plans:' in ${PROJECT_FILE}`);
	return findPlans(project.root, globs);
}

const stepLine = (step: PlanStep, indent: string) => `${indent}- line ${step.line}: ${step.text}`;

function openSteps(steps: PlanStep[], indent = ''): string[] {
	return steps.flatMap((step) => {
		const subs = openSteps(step.subItems, `${indent}  `);
		if (step.state === 'open') return [stepLine(step, indent), ...subs];
		// A done step with open sub-items is shown so the sub-items keep their parent.
		return step.state === 'done' && subs.length ? [`${indent}- line ${step.line} (done): ${step.label}`, ...subs] : [];
	});
}

const subcommands = {
	async list(args, io) {
		const { values } = parseCommandArgs(args, { ...jsonOption, all: { type: 'boolean' } });
		const project = requireProject(io);
		// A program that reads every project meets ones without Plans; for it that is an empty list, not a fault.
		const { plans, problems } = values.json && !project.file?.plans.length ? { plans: [], problems: [] } : plansOf(project);
		const shown = values.all ? plans : plans.filter(isOpenPlan);
		if (values.json) {
			printJson(io, { plans: shown.map(planJson), problems });
			return 0;
		}
		if (!shown.length) io.out(values.all ? 'no Plans' : 'no open Plans (--all shows every Plan)');
		for (const plan of shown) io.out(planSummary(plan));
		for (const problem of problems) io.err(`kalfa: ${problem}`);
		return 0;
	},
	async show(args, io) {
		const { values, positionals } = parseCommandArgs(args, jsonOption, true);
		const [path] = positionals;
		if (!path || positionals.length > 1) throw new UsageError('give one Plan path');
		const { plans } = plansOf(requireProject(io));
		const plan: Plan | undefined = plans.find((p) => p.path === path);
		if (!plan) throw new KalfaError(`no Plan '${path}' among the ones the plans: globs find (kalfa planner plan list --all)`);
		if (values.json) {
			printJson(io, { plan: planDetailJson(plan) });
			return 0;
		}
		const steps = openSteps(plan.steps);
		io.out([planSummary(plan), '', steps.length ? 'Open steps:' : 'No open steps.', ...steps].join('\n'));
		return 0;
	},
	async check(args, io) {
		parseCommandArgs(args, {});
		const { plans, problems } = plansOf(requireProject(io));
		const all = [...problems, ...plans.flatMap((plan) => planStepProblems(plan).map((p) => `${plan.path}: ${p}`))];
		for (const problem of all) io.err(problem);
		for (const plan of plans) for (const note of planLengthNotes(plan)) io.out(`note: ${plan.path}: ${note}`);
		if (all.length) return 1;
		io.out(`${plans.length} Plan(s), ${openAnywhere(plans.flatMap((p) => p.steps)).length} open step(s): no problems`);
		return 0;
	},
} satisfies Record<string, Run>;

export const planCommand = commandGroup({
	name: 'plan',
	old: 'plan',
	commands: [
		{ name: 'list', audience: 'person', summary: 'The open Plans, each with its next step', usage: '[--all] [--json]', run: subcommands.list },
		{ name: 'show', audience: 'person', summary: 'One Plan with its open steps', usage: '<path> [--json]', run: subcommands.show },
		{ name: 'check', audience: 'agent', summary: 'Find the faults of the Plan pages', usage: '', about: `A line that starts with "note:" is no fault and leaves the exit code as it is: it names an open Plan with more than ${OPEN_STEPS_MAX} open steps, or an open step with more than ${STEP_WORDS_MAX} words.`, run: subcommands.check },
	],
});
