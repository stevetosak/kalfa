// `kalfa setup init`: turns a repository into a kalfa project. It writes
// `kalfa.yaml`, makes git ignore `.kalfa/`, and imports `AGENTS.md` into each
// harness's own instruction file that would otherwise hide it. It changes
// committed files, so it prints each change, and --dry-run only prints.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { Adapter } from '../../adapters/adapter.ts';
import { KalfaError } from '../../core/errors.ts';
import type { ModuleDirs } from '../../core/module-dirs.ts';
import { type ModuleCatalog, moduleCatalog, namesOn } from '../../core/module-catalog.ts';
import { listNotice } from '../../core/listed-modules.ts';
import { coreIn, loadModuleSource } from '../../core/module-source.ts';
import { findPlans } from '../../core/plans.ts';
import { isPrivateDirIgnored, PRIVATE_DIR } from '../../core/private-dir.ts';
import { AGENTS_FILE, PROJECT_FILE } from '../../core/project.ts';
import { loadSettings } from '../../core/settings.ts';
import { type Command, parseCommandArgs } from '../command.ts';
import { printHeading, say } from '../output.ts';
import { requireProject } from '../project.ts';

const DEFAULT_PLANS = 'docs/**/*.md';

/**
 * The Modules that are on in every repository of this machine, a chosen one
 * among them (a personal Module never goes in a committed file), and the
 * others the project can still choose.
 */
function moduleChoiceLines(catalog: ModuleCatalog, chosen: readonly string[]): string[] {
	const machine = [...namesOn(catalog, 'machine'), ...namesOn(catalog, 'default')].sort();
	const others = catalog.modules.filter((module) => module.kind !== 'core').map((module) => module.name).filter((name) => !machine.includes(name) && !chosen.includes(name));
	return [
		`On in every repository of this machine: ${machine.length ? machine.join(', ') : 'none'}`,
		...chosen.filter((name) => machine.includes(name)).map((name) => `note: ${name} is on already on this machine; name it in ${PROJECT_FILE} only to turn it on for everyone who works here`),
		`You can turn on here: ${others.length ? `${others.join(', ')} (kalfa setup modules says what each does)` : 'none'}`,
	];
}

export function initCommand(adapters: ReadonlyMap<string, Adapter>, moduleDirs: ModuleDirs): Command {
	return {
		name: 'init',
		audience: 'person',
		summary: 'Make this repository a kalfa project',
		old: [{ name: 'init' }],
		usage: '[--module <name>]... [--plans <glob>]... [--dry-run]',
		options: [
			['--module', 'a Module to turn on here'],
			['--plans', 'where the Plan pages are; docs/**/*.md when a Plan is there already'],
			['--dry-run', 'shows the changes and writes nothing'],
		],
		async run(args, io) {
			const { values } = parseCommandArgs(args, {
				module: { type: 'string', multiple: true },
				plans: { type: 'string', multiple: true },
				'dry-run': { type: 'boolean' },
			});
			const { root, file } = requireProject(io);
			if (file) throw new KalfaError(`${PROJECT_FILE} exists already\nEdit its modules: (kalfa setup modules shows them), then run kalfa setup build`);
			const modules = values.module ?? [];
			const dirs = moduleDirs(io.env);
			const notice = listNotice([{ where: '--module', names: modules }], coreIn(dirs));
			if (notice) throw new KalfaError(notice);
			for (const name of modules) loadModuleSource(dirs, name);
			// Without --plans, the documentation folder counts when it holds a Plan.
			const plans = values.plans ?? (findPlans(root, [DEFAULT_PLANS]).plans.length ? [DEFAULT_PLANS] : []);

			const changes: Array<{ say: string; apply: () => void }> = [];
			const text = `${stringify({ schema: 1, modules, plans }, { flow: false }).trimEnd()}\n`;
			changes.push({ say: `write ${PROJECT_FILE} (commit it):\n${text.trimEnd().replace(/^/gm, '  ')}`, apply: () => writeFileSync(join(root, PROJECT_FILE), text) });

			if (!isPrivateDirIgnored(root)) {
				const ignore = join(root, '.gitignore');
				const lead = existsSync(ignore) && !readFileSync(ignore, 'utf8').endsWith('\n') ? '\n' : '';
				changes.push({ say: `add ${PRIVATE_DIR}/ to .gitignore (commit it)`, apply: () => appendFileSync(ignore, `${lead}${PRIVATE_DIR}/\n`) });
			}

			const hints: string[] = [];
			for (const adapter of adapters.values()) {
				const own = adapter.project?.instructions;
				if (!own || !existsSync(join(root, own.file))) continue;
				const current = readFileSync(join(root, own.file), 'utf8');
				if (current.split('\n').some((line) => line.trim() === own.importLine)) continue;
				if (existsSync(join(root, AGENTS_FILE))) {
					changes.push({ say: `import ${AGENTS_FILE} at the top of ${own.file} (commit it)`, apply: () => writeFileSync(join(root, own.file), `${own.importLine}\n\n${current}`) });
				} else {
					hints.push(`${own.file} holds this repository's instructions; move the part every harness needs to ${AGENTS_FILE} and import it with ${own.importLine}`);
				}
			}

			say(io, ...changes.map((change) => change.say), ...hints.map((hint) => `note: ${hint}`));
			printHeading(io, 'Modules');
			say(io, ...moduleChoiceLines(moduleCatalog(dirs, loadSettings(io.env), undefined), modules), '');
			if (values['dry-run']) {
				say(io, 'dry run: nothing was written');
				return 0;
			}
			for (const change of changes) change.apply();
			say(io, modules.length ? 'next: kalfa setup build' : `next: name Modules in ${PROJECT_FILE}, then kalfa setup build`);
			return 0;
		},
	};
}
