// For the tests of the Notes: the command as the CLI runs it, files in the forms
// from before the Note, and homes with the number 6 and 7.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { noteCommand } from '../src/cli/commands/note.ts';
import type { NoteConflictJson, NoteFolderJson, NoteJson, TopicJson } from '../src/cli/json.ts';
import { KalfaError } from '../src/core/errors.ts';
import { commitHome, projectLayerOfKey } from '../src/core/memory/home.ts';
import { BEFORE_NOTES, formatPath } from '../src/core/memory/home-format.ts';
import { captureIo, machineNamed, tempDir, tempRepo } from './helpers.ts';
import { git } from './homes-fixtures.ts';

/** A time as Go writes it, which a JavaScript Date would cut. */
export const NINE = '2026-01-05T09:12:44.123456789Z';
export const NINE_LATER = '2026-01-06T10:00:00.987654321+01:00';

export interface Answer {
	machine?: string;
	notes: NoteJson[];
	topics: TopicJson[];
	places: NoteFolderJson[];
	problems: string[];
	conflicts: NoteConflictJson[];
	note: NoteJson;
}

export interface Ran {
	code: number;
	out: string;
	err: string;
}

/** Runs the command as main does: a refusal is a line on stderr and the exit code 1. */
export async function runNote(cwd: string, env: NodeJS.ProcessEnv, args: string[], stdin = ''): Promise<Ran> {
	const io = captureIo(cwd, env, stdin);
	let code: number;
	try {
		code = await noteCommand.run(args, io);
	} catch (error) {
		if (!(error instanceof KalfaError)) throw error;
		io.err(error.message);
		code = 1;
	}
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

/** A machine, its projects as repositories with a key, and the command in each place. */
export function noteMachine(projects: readonly string[] = ['github.com/o/shop'], list = '') {
	const env = machineNamed('laptop');
	if (list) writeFileSync(join(env.XDG_CONFIG_HOME!, 'kalfa', 'config.yaml'), `schema: 1\nmachine: laptop\nsync-list: ${list}\n`);
	const repos = projects.map((key) => {
		const dir = tempRepo();
		git(dir, 'init', '-q');
		git(dir, 'remote', 'add', 'origin', `https://${key}.git`);
		return dir;
	});
	const outside = tempDir();
	const run = (cwd: string, args: string[], stdin?: string) => runNote(cwd, env, args, stdin);
	/** The document that a run which must succeed prints. */
	const json = async (cwd: string, args: string[], stdin?: string): Promise<Answer> => {
		const { code, out, err } = await run(cwd, [...args, '--json'], stdin);
		assert.equal(code, 0, err);
		const { schema, ...answer } = JSON.parse(out);
		assert.equal(schema, 2);
		return answer;
	};
	/** Why a run is refused; it must be, with one line. */
	const refusal = async (cwd: string, args: string[], stdin?: string): Promise<string> => {
		const { code, out, err } = await run(cwd, args, stdin);
		assert.deepEqual({ code, out }, { code: 1, out: '' }, `${args.join(' ')} is refused`);
		assert.ok(!err.includes('\n'), 'one line');
		return err;
	};
	const apply = (changes: object[], args: string[] = ['--operator'], cwd = outside) => json(cwd, ['apply', ...args], document(changes));
	return { env, repos, shop: repos[0]!, outside, run, json, refusal, apply };
}
export type NoteMachine = ReturnType<typeof noteMachine>;

export const document = (changes: object[]): string => JSON.stringify({ schema: 2, changes });

/** A card of booster with each field that its file can have. */
export const card = {
	schema: 1,
	id: '3f9a01bc',
	project: 'Shop',
	machine: 'laptop',
	column: 'done',
	rank: 1.5,
	approved: NINE,
	readyOn: 'laptop',
	notes: [{ text: 'Second idea', written: NINE_LATER, context: 'the window' }, { text: 'Dark mode?', written: NINE }],
	title: 'Dark mode',
	goal: 'A goal',
	doneWhen: 'It is dark',
	topic: '77aa00ff',
	mark: { kind: 'built', reason: 'It is there' },
	yours: ['title', 'mark', 'place'],
	task: { key: 'github.com/o/other', project: 'Other', id: 'feat-dark' },
	sentBack: { words: 'Not yet', at: NINE, session: { id: 's1' } },
	pullRequest: 'https://github.com/o/shop/pull/1',
	closed: { how: 'accepted', at: NINE_LATER, session: { id: 's1', title: 'T' }, result: 'It holds', verdict: 'holds', done: 'The work' },
	joined: { how: 'merge', at: NINE, cards: [{ id: 'aa', column: 'inbox', notes: [{ text: 'Part', written: NINE }] }] },
	local: true,
	added: { later: [2, 1] },
};
export const oldTopic = { schema: 1, id: '77aa00ff', project: 'Shop', made: NINE, name: 'Looks', about: 'How it looks', yours: ['name'], local: true, added: 1 };
/** A raw card, as the Operator just wrote it. */
export const rawCard = (id: string, more: object = {}) => ({ schema: 1, id, machine: 'laptop', column: 'inbox', notes: [{ text: `Idea ${id}`, written: NINE }], ...more });
export const item = (status: 'open' | 'taken' | 'dropped', more = '') => `---\nschema: 1\nstatus: ${status}\nsummary: Later on\ncreated: 2026-01-02\n${more}---\n\nWhy it waits.\n`;

/** Puts files into a home as another program does, by their path in it. */
export function putFiles(home: string, files: Record<string, string | object>): void {
	for (const [path, content] of Object.entries(files)) {
		const full = join(home, path);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, typeof content === 'string' ? content : `${JSON.stringify(content, undefined, 2)}\n`);
	}
}

/** Where the files of a project lie in a home. */
export const inProject = (key: string, file: string): string => join(projectLayerOfKey('', key).dir, file);

/** A home with this number, as a kalfa of then left it. */
export function homeWith(home: string, files: Record<string, string | object>, format = BEFORE_NOTES): void {
	commitHome(home, {}, 'a home');
	putFiles(home, files);
	writeFileSync(formatPath(home), `format: ${format}\n`);
	git(home, 'add', '-A');
	git(home, 'commit', '-q', '-m', `a home with the number ${format}`);
}

/** What booster keeps on a machine, whose name it has from the host. */
export function board(env: NodeJS.ProcessEnv, machine = 'laptop'): void {
	const dir = join(env.HOME!, '.local', 'state', 'booster');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'cards-here.json'), JSON.stringify({ machine, asides: { aa01: {}, gone: {} } }));
	writeFileSync(join(dir, 'cards-starts.json'), JSON.stringify({ given: { dd04: {} }, waits: null }));
}
