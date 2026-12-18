// `kalfa docs draft`: the Log's first draft from the Task Record (draft.ts).
// `kalfa docs check`: the Definition of Done gate on demand, before the PR.
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import picomatch from 'picomatch';
import { type Command, commandGroup, type ModuleCommands, parseCommandArgs } from '../../src/cli/command.ts';
import { taskId } from '../../src/cli/commands/task.ts';
import { requireProject } from '../../src/cli/project.ts';
import { printText, say } from '../../src/cli/output.ts';
import { KalfaError } from '../../src/core/errors.ts';
import { readRecord } from '../../src/core/task-store.ts';
import { logDraft, logFileIn } from './draft.ts';
import { checkBranch, defaultBranch } from './gate.ts';
import { docsSettings, HOW_TO_PASS } from './handlers.ts';

const isDir = (path: string) => path.endsWith('/') || (existsSync(path) && statSync(path).isDirectory());

export function docsCommand(today = () => new Date().toISOString().slice(0, 10)): ModuleCommands {
	const draft: Command = {
		name: 'draft',
		audience: 'agent',
		summary: 'Draft the Log from the Task Record',
		usage: '[--task <id>] [--out <dir or file>]',
		about: 'Without --out it prints the draft.',
		async run(args, io) {
			const { values } = parseCommandArgs(args, { task: { type: 'string' }, out: { type: 'string' } });
			const project = requireProject(io);
			const id = taskId(project, values.task, io.env);
			const record = readRecord(project.root, id, io.env);
			if (!record) throw new KalfaError(`no Task Record '${id}'; start one with: kalfa planner task start "<goal>" --done-when "<finish line>"`);
			const text = logDraft(record, today());
			if (!values.out) {
				printText(io, text.trimEnd());
				return 0;
			}
			const out = resolve(io.cwd, values.out);
			const file = isDir(out) ? logFileIn(out, record, today()) : out;
			if (existsSync(file)) throw new KalfaError(`${file} exists; kalfa docs draft does not overwrite a page`);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text);
			say(io, `Drafted the Log of Task ${record.id}: ${file}`);
			const { logs } = docsSettings(project);
			if (!picomatch(logs)(relative(project.root, file))) io.err(`kalfa docs: ${file} is not under ${logs.join(', ')}, so the gate does not count it as a Log.`);
			return 0;
		},
	};
	const check: Command = {
		name: 'check',
		audience: 'agent',
		summary: 'Check the Definition of Done before a pull request',
		usage: '[--base <branch>] [--head <branch>]',
		about: 'The exit code is 1 when the branch has no Log.',
		async run(args, io) {
			const { values } = parseCommandArgs(args, { base: { type: 'string' }, head: { type: 'string' } });
			const project = requireProject(io);
			const { logs, base } = docsSettings(project);
			const verdict = checkBranch({ dir: io.cwd, logGlobs: logs, base: values.base ?? base ?? defaultBranch(io.cwd), head: values.head });
			if (verdict.ok) {
				say(io, `Definition of Done met (${verdict.range}): Log ${verdict.logs.join(', ')}.`);
				return 0;
			}
			io.err(`Definition of Done not met (${verdict.range}): ${verdict.problem}. ${HOW_TO_PASS}`);
			return 1;
		},
	};
	return commandGroup({ name: 'docs', summary: 'The Log of a change, checked before a pull request', commands: [draft, check] });
}
