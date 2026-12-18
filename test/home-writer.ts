// One process of the tests of the Memory home's lock (home-lock.test.ts): it
// waits for the file `start`, so that all processes of a test begin at once,
// then does its job `count` times. Run as
// `node home-writer.ts <job> <home's machine folder> <start> <name> <count>`.
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { noteStep } from '../modules/agents/threads.ts';
import { noteCommand } from '../src/cli/commands/note.ts';
import { ruleCommand } from '../src/cli/commands/rule.ts';
import { commitHome } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { withHomeLock } from '../src/core/memory/home-lock.ts';
import { sleepSync } from '../src/core/sleep.ts';
import { captureIo } from './helpers.ts';

/** The thread, and the summary of the rules, that every process writes. */
export const SHARED_THREAD = 'shared';
export const SHARED_RULE = 'One rule for all';
/** The Note that they all change. */
export const SHARED_NOTE = 'aa01';

const [job, machine, start, name, count] = process.argv.slice(2) as [string, string, string, string, string];
const env = { HOME: machine };
const home = memoryHome(env);

/** Where the process that stands in for booster writes its notes. */
export const NOTES = join('projects', 'example.org', 'team', 'app', 'notes');

/** Writes one note as booster does: whole, under a name with a dot beside it, then renamed; without the home's lock. */
export function writeNote(path: string, text: string): void {
	const unfinished = join(dirname(path), `.note.json-${Math.random()}`);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(unfinished, text);
	renameSync(unfinished, path);
}

const jobs: Record<string, (id: string) => unknown> = {
	/** A commit of a file of its own. */
	commit: (id) => commitHome(home, { write: [{ path: join(home, 'files', `${id}.md`), text: `${id}\n` }] }, `write ${id}`),
	/** A change of the one thread. */
	note: (id) => noteStep(home, SHARED_THREAD, { by: 'infra', at: new Date().toISOString(), text: id }, id),
	/** A rule whose id every process wants. */
	rule: (id) => ruleCommand(new Map(), () => []).run(['add', '--layer', 'personal', '--summary', SHARED_RULE], captureIo(machine, env, id)),
	/** A Note of its own. */
	addNote: (id) => noteCommand.run(['add', '--layer', 'personal', '--id', id, '--title', id], captureIo(machine, env)),
	/** A field of the one Note, which no other process changes: each change is made on the Note as it is then. */
	shapeNote: (id) => noteCommand.run(['change', SHARED_NOTE, ...(name === 'p1' ? ['--title', id] : name === 'p2' ? ['--goal', id] : ['--task', `${id}`])], captureIo(machine, env)),
	/** Adds its id to the goal of the one Note as booster does: on the version it read, and again on the one it gets back. */
	applyNote: async (id) => {
		const run = async (args: string[], stdin = '') => {
			const io = captureIo(machine, env, stdin);
			return { code: await noteCommand.run([...args, '--json'], io), answer: JSON.parse(io.stdout.join('')) };
		};
		let { note } = (await run(['show', SHARED_NOTE])).answer;
		for (;;) {
			const change = { change: SHARED_NOTE, base: note.version, set: { goal: `${note.goal} ${id}` } };
			const { code, answer } = await run(['apply'], JSON.stringify({ schema: 2, changes: [change] }));
			if (code === 0) return;
			note = answer.conflicts[0].note;
		}
	},
	/** booster beside all of them, until the file `<start>.stop` is there: a few notes that change their length all the time, and go now and then. */
	booster: (id) => {
		if (existsSync(`${start}.stop`)) process.exit(0);
		const n = Number(id.split('-').at(-1));
		const path = join(home, NOTES, `${n % 5}.json`);
		if (n % 4) writeNote(path, `${JSON.stringify({ id, text: 'x'.repeat((n * 7919) % 20_000) })}\n`);
		else rmSync(path, { force: true });
		sleepSync(3);
	},
	/** Holds the lock again and again with no pause, until the file `<start>.stop` is there; the size of `<start>.count` is how often. */
	busy: () => {
		if (existsSync(`${start}.stop`)) process.exit(0);
		withHomeLock(home, () => {
			appendFileSync(`${start}.count`, '.');
			sleepSync(40);
		});
	},
	/** Holds the lock in the middle of a change until it is killed. */
	hold: (id) =>
		withHomeLock(home, () => {
			writeFileSync(join(home, `${id}.md`), 'written, not committed\n');
			writeFileSync(`${start}.held`, '');
			sleepSync(60_000);
		}),
};

if (job) {
	while (!existsSync(start)) sleepSync(1);
	for (let n = 1; n <= Number(count); n++) await jobs[job]!(`${name}-${n}`);
}
