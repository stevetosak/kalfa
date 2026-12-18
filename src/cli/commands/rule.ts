// `kalfa rules`: the only way the agent writes a rule (ADR 0003). A rule lives
// in its layer's Rule pack in the Memory home, apart from the Memory records;
// each write is checked (length, path patterns, layer), committed in the
// Memory home, and written again as the Instruction files: the Personal
// layer's in the harnesses' user folders, a project's or an Agent's through
// `kalfa setup build` in this repository. `migrate` moves the rule records of every layer into their
// packs once, with their text unchanged.
import { isDeepStrictEqual } from 'node:util';
import type { Adapter } from '../../adapters/adapter.ts';
import { KalfaError } from '../../core/errors.ts';
import { allLayers, type Layer, type LayerChoice, projectKey, readLayer, recordPath } from '../../core/memory/home.ts';
import { withHomeLock } from '../../core/memory/home-lock.ts';
import { checkHeader, type MemoryRecord, renderMemoryRecord, ruleText, slugOf } from '../../core/memory/record.ts';
import type { ModuleDirs } from '../../core/module-dirs.ts';
import { loadProject } from '../../core/project.ts';
import { checkPackRule, commitPack, type PackRule, packPath, readPack, type RuleForm, type RuleLimits, scanPack } from '../../core/rules/pack.ts';
import { refreshEachHarness } from '../../core/rules/session.ts';
import { loadSettings, memoryBudgets } from '../../core/settings.ts';
import { commandGroup, type ModuleCommands, parseCommandArgs, type Run, UsageError } from '../command.ts';
import type { Io } from '../io.ts';
import { buildProject, changeLines } from './build.ts';
import { firstOf, type Group, type Item, plural, printList, say } from '../output.ts';
import { homeFor, idLayers, layerFor, layerName, layersFor, onlyOne } from '../layers.ts';
import { machineChange, machineFrom, machineLines, machineOption } from '../machine-option.ts';

const today = () => new Date().toLocaleDateString('sv-SE');

const limits = (io: Io): RuleLimits => ({ ruleChars: memoryBudgets(loadSettings(io.env)).ruleChars });

const formOptions = {
	path: { type: 'string', multiple: true },
	skill: { type: 'string' },
} as const;

/** The form the options ask for; `undefined` when they name none. */
function formOf(values: { path?: string[]; skill?: string; always?: boolean }): { form: RuleForm; paths?: string[]; description?: string } | undefined {
	const named = [values.path?.length ? '--path' : '', values.skill !== undefined ? '--skill' : '', values.always ? '--always' : ''].filter(Boolean);
	if (named.length > 1) throw new UsageError(`a rule has one form: give only one of ${named.join(', ')}`);
	if (values.path?.length) return { form: 'path', paths: values.path };
	if (values.skill !== undefined) return { form: 'skill', description: values.skill };
	if (values.always) return { form: 'always' };
	return undefined;
}

const firstLine = (text: string) => text.split('\n')[0]!;
const restOf = (text: string) => text.split('\n').slice(1).join('\n').trim();
const compose = (line: string, rest: string) => (rest ? `${line.trim()}\n${rest.trim()}` : line.trim());

/** The rule `id` in the layers this directory sees, or in the one named. */
function findRule(io: Io, id: string, name: LayerChoice | undefined): { layer: Layer; rule: PackRule; pack: PackRule[] } {
	const found = layersFor(io, name).flatMap((layer) => {
		const pack = readPack(layer);
		const rule = pack.find((r) => r.id === id);
		return rule ? [{ layer, rule, pack }] : [];
	});
	if (!found.length) throw new KalfaError(`no rule '${id}'${name ? ` in the ${name} layer` : ''}\nAll of them: kalfa rules list`);
	return onlyOne(found, id, name);
}

/** The ids that a new rule of `layer` cannot have. */
const takenIds = (io: Io, layer: Layer): Set<string> => new Set(idLayers(io, layer).flatMap((l) => scanPack(l).rules.map((r) => r.id)));

function uniqueId(taken: ReadonlySet<string>, wanted: string): string {
	if (!taken.has(wanted)) return wanted;
	for (let n = 2; ; n++) if (!taken.has(`${wanted}-${n}`)) return `${wanted}-${n}`;
}

/**
 * Writes the Instruction files of the layers that changed: the Personal
 * layer's for each harness `kalfa setup install` recorded them for, this
 * repository's by `kalfa setup build`; another repository's at its own build. A
 * failure here leaves the rule saved and says what to run.
 */
function writeFiles(io: Io, layers: readonly Layer[], adapters: ReadonlyMap<string, Adapter>, moduleDirs: ModuleDirs): void {
	if (layers.some((layer) => layer.local)) io.out('The rule holds in the Local projects of this machine: it is in no file, and each of their sessions gets it in its session report');
	if (layers.some((layer) => layer.name === 'personal' && !layer.local)) {
		const { written, problems } = refreshEachHarness(io.env, adapters.values());
		for (const problem of problems) io.err(`kalfa rules: ${problem}`);
		io.out(written.length ? `Personal rules written for ${written.join(', ')}` : "Personal rules: no harness has kalfa setup install's rule files yet; kalfa setup install writes them, and until then they load from the session report");
	}
	const agent = layers.find((layer) => layer.agent);
	if (agent) io.out(`The repository of Agent ${agent.agent}, ${agent.label}, gets the rule as files at its own kalfa setup build; until then it loads from the session report there`);
	const project = loadProject(io.cwd);
	if (!project || !layers.some((layer) => layer.name === 'project' && layer.label === projectKey(project.root))) return;
	if (!project.file) {
		io.out("Project rules: this repository has no kalfa.yaml, so they load from the session report (kalfa setup init, then kalfa setup build, writes them as files)");
		return;
	}
	try {
		const run = buildProject(project, adapters, moduleDirs(io.env), io.env, { offline: true });
		io.out('Project rules: kalfa setup build');
		say(io, ...changeLines(run.report).map((line) => `  ${line}`));
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		io.err(`kalfa rules: the rule is saved, but kalfa setup build did not run: ${error.message}`);
	}
}

const formText = (rule: PackRule) => (rule.form === 'path' ? `path ${rule.paths!.join(', ')}` : rule.form === 'skill' ? `skill: ${rule.description}` : 'always');
const describe = (rule: PackRule) => (rule.machine === undefined ? formText(rule) : `on ${rule.machine}, ${formText(rule)}`);

/** A rule in the list: the work or the files that bring it, where it does not load always. */
const ruleItem = (rule: PackRule): Item => ({
	state: rule.form,
	id: rule.id,
	text: `${rule.machine === undefined ? '' : `(on ${rule.machine}) `}${firstLine(rule.text)}`,
	more: rule.form === 'always' ? [] : [['when', rule.form === 'path' ? rule.paths!.join(', ') : rule.description!]],
});

/** What a written rule that names a machine does there and here. */
function machineNote(io: Io, layer: Layer, { machine }: PackRule): void {
	for (const line of machineLines(io.env, machine)) io.out(line);
	if (machine !== undefined && layer.name === 'project') io.out(`No build writes it into the repository: the sessions on ${machine} get it in their session report`);
}

/**
 * Every active rule record of every layer goes into its layer's pack with
 * its text unchanged and loading always; the record is closed with a
 * pointer to its file. One commit; nothing is written when a rule id is
 * already in a pack.
 */
function migrateRules(io: Io, home: string, dryRun: boolean): Layer[] {
	const date = today();
	const moves = allLayers(home).flatMap((layer) => {
		const records = readLayer(layer).filter((r) => r.header.type === 'rule' && r.header.status === 'active');
		return records.length ? [{ layer, records, pack: readPack(layer) }] : [];
	});
	const clashes = moves.flatMap(({ layer, records, pack }) => records.filter((r) => pack.some((rule) => rule.id === r.id)).map((r) => `${layer.label}: ${r.id}`));
	if (clashes.length) throw new KalfaError(`these rules are already in their Rule pack, so nothing was moved: ${clashes.join(', ')}`);
	if (!moves.length) {
		io.out('no active rule records; nothing to move');
		return [];
	}
	const records: Array<{ path: string; text: string }> = [];
	const changes = moves.map(({ layer, records: rules }) => {
		const write = rules.map((record): PackRule => ({ id: record.id, form: 'always', text: ruleText(record), machine: record.header.machine }));
		for (const record of rules) {
			const pointer = `Moved to the Rule pack on ${date}: ${packPath(layer, record.id, 'always')}.`;
			const closed: MemoryRecord = { ...record, header: checkHeader({ ...record.header, status: 'closed' }), body: record.body ? `${record.body}\n\n${pointer}` : pointer };
			records.push({ path: recordPath(layer, record.id), text: renderMemoryRecord(closed) });
		}
		io.out(`${layer.label}: ${write.length} rule record(s) → ${packPath(layer, '<id>', 'always')}`);
		return { layer, write };
	});
	const total = changes.reduce((n, c) => n + c.write.length, 0);
	if (dryRun) {
		io.out(`dry run: ${total} rule(s) would move; nothing was written`);
		return [];
	}
	commitPack(changes, `migrate ${total} rule record(s) to the Rule packs`, { write: records });
	io.out(`Moved ${total} rule(s); each record is closed with a pointer to its file`);
	const projects = changes.filter((c) => c.layer.name === 'project').map((c) => c.layer.label);
	if (projects.length) io.out(`Run kalfa setup build in each of these repositories to write their rules as files (until then they load from the session report): ${projects.join(', ')}`);
	return changes.map((c) => c.layer);
}

type Subcommand = (args: string[], io: Io) => Promise<Layer[]>;

const subcommands = {
	async add(args, io) {
		const { values } = parseCommandArgs(args, { layer: { type: 'string' }, summary: { type: 'string' }, id: { type: 'string' }, ...machineOption, ...formOptions });
		const name = layerName(values.layer);
		if (!name) throw new UsageError('give --layer personal, project or agent');
		if (!values.summary?.trim()) throw new UsageError('give --summary "<the rule, one line>"');
		if (values.summary.includes('\n')) throw new UsageError('the summary is the rule in one line; the reasons go on stdin');
		const layer = layerFor(io, name);
		const form = formOf(values) ?? { form: 'always' };
		const wanted = values.id ?? slugOf(values.summary);
		const machine = machineFrom(values);
		const text = compose(values.summary, await io.stdin());
		const rule = withHomeLock(layer.home, () => {
			// A write must see the whole pack, so a file that is no rule stops it.
			readPack(layer);
			const taken = takenIds(io, layer);
			if (values.id && taken.has(values.id)) throw new KalfaError(`'${values.id}' already exists in the ${layer.label} layer (kalfa rules change)`);
			const rule = checkPackRule({ id: uniqueId(taken, wanted), ...form, text, machine }, limits(io));
			commitPack([{ layer, write: [rule] }], `add rule ${rule.id} (${layer.label}, ${rule.form})`);
			return rule;
		});
		io.out(`Added the rule ${rule.id} (${describe(rule)}) to the ${layer.label} layer: ${packPath(layer, rule.id, rule.form)}`);
		machineNote(io, layer, rule);
		return [layer];
	},

	async change(args, io) {
		const { values, positionals } = parseCommandArgs(args, { layer: { type: 'string' }, summary: { type: 'string' }, always: { type: 'boolean' }, ...machineChange, ...formOptions }, true);
		const [id, ...extra] = positionals;
		if (!id || extra.length) throw new UsageError('give the id of one rule');
		if (values.summary?.includes('\n')) throw new UsageError('the summary is the rule in one line; the reasons go on stdin');
		const name = layerName(values.layer);
		const newForm = formOf(values);
		const rest = (await io.stdin()).trim();
		const { layer, rule } = withHomeLock(homeFor(io), () => {
			const { layer, rule: old } = findRule(io, id, name);
			const form = newForm ?? { form: old.form, paths: old.paths, description: old.description };
			const text = compose(values.summary ?? firstLine(old.text), rest || restOf(old.text));
			const rule = checkPackRule({ id, ...form, text, machine: machineFrom(values, old.machine) }, limits(io));
			if (isDeepStrictEqual(rule, old)) throw new KalfaError(`nothing to change in '${id}': give --summary, a form (--path, --skill, --always), --machine, --all-machines or new reasons on stdin`);
			commitPack([{ layer, write: [rule], remove: rule.form === old.form ? [] : [old] }], `change rule ${id} (${layer.label}, ${rule.form})`);
			return { layer, rule };
		});
		io.out(`Changed the rule ${id} (${describe(rule)}) in the ${layer.label} layer`);
		machineNote(io, layer, rule);
		return [layer];
	},

	async remove(args, io) {
		const { values, positionals } = parseCommandArgs(args, { layer: { type: 'string' } }, true);
		const [id, ...reasonWords] = positionals;
		const reason = reasonWords.join(' ').replace(/\s+/g, ' ').trim();
		if (!id || !reason) throw new UsageError('give the id and the reason: kalfa rules remove <id> "<why it no longer holds>"');
		const name = layerName(values.layer);
		const layer = withHomeLock(homeFor(io), () => {
			const { layer, rule } = findRule(io, id, name);
			commitPack([{ layer, remove: [rule] }], `remove rule ${id} (${layer.label}): ${reason}`);
			return layer;
		});
		io.out(`Removed the rule ${id} from the ${layer.label} layer; the Memory home's history keeps it`);
		return [layer];
	},

	async list(args, io) {
		const { values } = parseCommandArgs(args, { layer: { type: 'string' }, all: { type: 'boolean' } });
		const rules = layersFor(io, layerName(values.layer)).flatMap((layer) => readPack(layer).map((rule) => ({ layer, rule })));
		const { shown, left } = firstOf(rules, values.all, 'rules');
		const groups = [...new Set(rules.map(({ layer }) => layer))].map((layer): Group => {
			const own = rules.filter((each) => each.layer === layer).length;
			return { title: `${layer.label}${layer.agent ? ` (Agent ${layer.agent})` : ''} · ${own}`, items: shown.filter((each) => each.layer === layer).map(({ rule }) => ruleItem(rule)) };
		});
		printList(io, { title: ['Rules', rules.length ? `${rules.length} in ${plural(groups.length, 'layer')}` : 'none here'], groups, left });
		return [];
	},

	async migrate(args, io) {
		const { values } = parseCommandArgs(args, { 'dry-run': { type: 'boolean' } });
		const home = homeFor(io);
		if (values['dry-run']) return migrateRules(io, home, true);
		return withHomeLock(home, () => migrateRules(io, home, false));
	},
} satisfies Record<string, Subcommand>;

/** The branch of the core Module rules; a command that changed a layer writes its Instruction files too. */
export function ruleCommand(adapters: ReadonlyMap<string, Adapter>, moduleDirs: ModuleDirs): ModuleCommands {
	const run = (subcommand: Subcommand): Run => async (args, io) => {
		const changed = await subcommand(args, io);
		if (changed.length) writeFiles(io, changed, adapters, moduleDirs);
		return 0;
	};
	return commandGroup({
		name: 'rules',
		core: true,
		old: 'rule',
		summary: 'The rules that agents follow, per layer',
		commands: [
			{ name: 'list', audience: 'person', summary: 'The rules of the layers that load here', usage: '[--layer personal|project|agent] [--all]', options: [['--all', 'every rule, where there are more than 50']], run: run(subcommands.list) },
			{
				name: 'add',
				audience: 'agent',
				summary: 'Add a rule to the Rule pack of a layer',
				usage: '--layer personal|project|agent --summary "<the rule, one line>" [--path <glob>]… [--skill "<the work it applies to>"] [--id <id>] [--machine <name>]',
				about: "The reasons, or a skill's procedure, come on stdin; give </dev/null for none.",
				options: [
					['--path', 'it loads with the files that match, not always'],
					['--skill', 'it loads as a skill, for the work that is named'],
					['--machine', 'the one machine it holds on; no other one loads it'],
				],
				run: run(subcommands.add),
			},
			{ name: 'change', audience: 'agent', summary: 'Change the text or the form of a rule', usage: '<id> [--layer …] [--summary "<…>"] [--path <glob>]… [--always] [--skill "<…>"] [--machine <name>|--all-machines]', about: 'New reasons on stdin replace the old ones; </dev/null keeps them.', run: run(subcommands.change) },
			{ name: 'remove', audience: 'agent', summary: 'Take a rule out of its Rule pack', usage: '<id> "<why it no longer holds>" [--layer …]', run: run(subcommands.remove) },
			{ name: 'migrate', audience: 'agent', summary: 'Move the old rule records into the Rule packs', usage: '[--dry-run]', about: 'Once: every active rule record of every layer moves into its Rule pack.', run: run(subcommands.migrate) },
		],
	});
}
