// One process of the tests of the Memory home's lock (home-lock.test.ts): it
// waits for the file `start`, so that all processes of a test begin at once,
// then does its job `count` times. Run as
// `node home-writer.ts <job> <home's machine folder> <start> <name> <count>`.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { noteStep } from '../modules/requests/threads.ts';
import { ruleCommand } from '../src/cli/commands/rule.ts';
import { commitHome } from '../src/core/memory/home.ts';
import { memoryHome } from '../src/core/memory/homes.ts';
import { withHomeLock } from '../src/core/memory/home-lock.ts';
import { sleepSync } from '../src/core/sleep.ts';
import { captureIo } from './helpers.ts';

/** The thread, and the summary of the rules, that every process writes. */
export const SHARED_THREAD = 'shared';
export const SHARED_RULE = 'One rule for all';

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
	/** booster beside all of them, until the file `<start>.stop` is there: a few notes that change their length all the time, and go now and then. */
	booster: (id) => {
		if (existsSync(`${start}.stop`)) process.exit(0);
		const n = Number(id.split('-').at(-1));
		const path = join(home, NOTES, `${n % 5}.json`);
		if (n % 4) writeNote(path, `${JSON.stringify({ id, text: 'x'.repeat((n * 7919) % 20_000) })}\n`);
		else rmSync(path, { force: true });
		sleepSync(3);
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
