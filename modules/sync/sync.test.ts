// The sync of two machines through one remote (ADR 0004): what merges, what
// stops and how it is repaired, and what a remote can do wrong. The live files
// of a machine are compared whole, so a sync that stops has touched none.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { activeDays, markActiveDay } from '../../src/core/active-days.ts';
import { writeCheckpoint } from '../../src/core/checkpoint.ts';
import { commitHome } from '../../src/core/memory/home.ts';
import { HOME_FORMAT } from '../../src/core/memory/home-format.ts';
import { withHomeLock } from '../../src/core/memory/home-lock.ts';
import { changeRecord, listRecords, readRecord } from '../../src/core/task-store.ts';
import { tempDir } from '../../test/helpers.ts';
import { cloned } from '../../test/space-fixtures.ts';
import { changesBetween, homeGit, moveLiveFiles } from './home-git.ts';
import { githubToken } from './made-up-secrets.ts';
import { REMOTE_REF } from './remote-home.ts';
import { dropRepair, syncHome, type SyncResult, syncLock, waitingCommits } from './sync.ts';
import { filesOf, git, inProject, KEY, type Machine, personal, recordText, twoMachines } from './sync-fixtures.ts';
import { mergeDir, noteState, readState, readStop } from './sync-folder.ts';

const A = 'personal/a.md';

test('machines in step change nothing; what one writes is on the other after a sync of each', async () => {
	const { one, two, tip } = await twoMachines();
	const before = [one, two].map((m) => m.state());
	for (const m of [one, two]) assert.deepEqual({ ...(await m.synced()), lastSynced: '' }, { outcome: 'synced', changed: [], sent: 0, waiting: 0, lastSynced: '' });
	assert.deepEqual([one, two].map((m) => m.state()), before);

	one.write({ [one.path('new')]: recordText('From one') });
	assert.equal(waitingCommits(one.home), 1);
	assert.equal((await one.synced()).sent, 1);
	assert.equal(waitingCommits(one.home), 0);
	assert.equal(tip(), one.state().head);
	assert.deepEqual((await two.synced()).changed, [one.path('new')]);
	assert.deepEqual(two.state(), one.state(), 'a fast-forward makes no commit of its own');
	assert.equal(git(two.home, 'status', '--porcelain'), '');
});

test('changes of different files on both machines merge, removed files and folders too, and what was edited by hand goes along', async () => {
	const { one, two } = await twoMachines();
	one.write({ [one.path('one')]: recordText('From one'), [inProject('skills/x/run.sh')]: '#!/bin/sh\n' });
	chmodSync(join(one.home, inProject('skills/x/run.sh')), 0o755);
	two.write({ [two.path('two')]: recordText('From two') });
	commitHome(two.home, { remove: [join(two.home, inProject('b.md'))] }, 'gone');
	await one.synced();
	writeFileSync(join(two.home, personal('by-hand')), recordText('By hand'));
	const merged = await two.synced();
	assert.deepEqual(merged.changed, [one.path('one'), inProject('skills/x/run.sh')].sort());
	await one.synced();
	assert.deepEqual(one.state(), two.state());
	assert.deepEqual(Object.keys(one.state().files), [A, 'format.yaml', personal('by-hand'), one.path('one'), two.path('two'), inProject('skills/x/run.sh')].sort());
	assert.equal(git(one.home, 'ls-files', '-s', inProject('skills/x/run.sh')).slice(0, 6), '100755');
	assert.equal(git(two.home, 'log', '-1', '--format=%s %an'), 'merge on two kalfa');
	assert.ok(!existsSync(mergeDir(two.home)), 'the worktree of a merge is gone after it');
	await one.synced();
});

const REGISTRY_THREAD = (messages: string) => `schema: 1\nsummary: A request.\nfrom:\n  agent: work\nto: infra\nstatus: taken\nhops: 1\ncreated: 2026-12-01T10:00:00.000Z\nmessages:\n  - verb: request\n    by: work\n    at: 2026-12-01T10:00:00.000Z\n    text: Please.\n${messages}`;
const message = (text: string) => `  - verb: note\n    by: infra\n    at: 2026-12-02T10:00:00.000Z\n    text: ${text}\n`;
const TASK = (sections: string) => `---\nschema: 1\ngoal: A goal.\nbranch: feat/x\nstatus: open\nstarted: 2026-12-01\n---\n${sections}`;
const section = (title: string) => `\n## Section: ${title}\n\n*Closed 2026-12-02T10:00:00.000Z*\n\n**Done:** ${title}.\n\n**Next:** More of ${title}.\n`;
const superseded = (by: string) => recordText('A fact', 'first line\nsecond line\nthird line', { status: 'superseded', 'superseded-by': by });

/** One file that both machines change so that no merge joins it, by what it is. `joined`: its repair. */
const STOPS: Record<string, { path: string; base?: string; one: string; two: string; joined: string }> = {
	'a record superseded on both': { path: A, one: superseded('from-one'), two: superseded('from-two'), joined: superseded('from-one') },
	'an id made twice': { path: inProject('same.md'), one: recordText('One text'), two: recordText('Another text'), joined: recordText('One text', 'Another text') },
	'a Section on each': { path: inProject('tasks/feat-x.md'), base: TASK(section('zero')), one: TASK(section('zero') + section('one')), two: TASK(section('zero') + section('two')), joined: TASK(section('zero') + section('one') + section('two')) },
	'a message on each': { path: 'requests/a-request.yaml', base: REGISTRY_THREAD(''), one: REGISTRY_THREAD(message('one')), two: REGISTRY_THREAD(message('two')), joined: REGISTRY_THREAD(message('one') + message('two')) },
};

/** Brings the two machines to the conflict: `one` has pushed its text, `two` has written its own. */
async function apart(machines: { one: Machine; two: Machine }, { path, base, one: ours, two: theirs }: (typeof STOPS)[string]): Promise<void> {
	const { one, two } = machines;
	if (base) {
		one.write({ [path]: base });
		await one.synced();
		await two.synced();
	}
	one.write({ [path]: ours });
	await one.synced();
	two.write({ [path]: theirs });
}

for (const [what, stop] of Object.entries(STOPS)) {
	test(`${what} stops the sync and leaves the live files; reads and writes go on; the repair takes in what was written meanwhile`, async () => {
		const world = await twoMachines();
		const { one, two, bare, tip } = world;
		await apart(world, stop);
		const [before, remote] = [two.state(), tip()];
		const result = await two.sync();
		assert.equal(result.outcome, 'stopped');
		assert.deepEqual(result.stop?.files.map(({ path, kind }) => [path, kind]), [[stop.path, 'conflict']]);
		assert.ok(result.reason?.includes(stop.path));
		assert.deepEqual(two.state(), before, 'the live files are byte for byte as they were');
		assert.equal(tip(), remote);

		// Neither another sync nor one that looks for a repair starts over it, and the first needs no remote.
		const texts = readFileSync(join(mergeDir(two.home), stop.path), 'utf8');
		git(bare, 'update-ref', '-d', 'refs/heads/memory');
		assert.equal((await two.sync({ limitMs: 1 })).outcome, 'stopped');
		assert.equal((await two.sync({ finish: true })).outcome, 'stopped');
		git(bare, 'update-ref', 'refs/heads/memory', remote);
		assert.equal(readFileSync(join(mergeDir(two.home), stop.path), 'utf8'), texts);

		two.write({ [two.path('meanwhile')]: recordText('Written during the repair') });
		assert.equal(two.read(stop.path), stop.two);
		const merge = mergeDir(two.home);
		writeFileSync(join(merge, stop.path), stop.joined);
		assert.equal((await two.sync({ finish: true })).outcome, 'stopped', 'not before it is added');
		git(merge, 'add', stop.path);
		assert.equal((await two.sync()).outcome, 'stopped', 'a sync in the background finishes no repair');
		await two.synced({ finish: true });
		await one.synced();
		for (const m of [one, two]) assert.equal(m.read(stop.path), stop.joined);
		assert.equal(one.read(two.path('meanwhile')), recordText('Written during the repair'));
		assert.deepEqual(one.state(), two.state());
		assert.ok(!existsSync(merge));
		assert.equal(git(two.home, 'for-each-ref', '--format=%(refname)', 'refs/kalfa'), '', 'nothing of the repair is left');
	});
}

test('Task Records, Checkpoints and Active days of two machines merge; Sections that both add to one record stop the sync, and neither is lost', async () => {
	const { one, two } = await twoMachines();
	const repos = [one, two].map(() => {
		const { main } = cloned({}, 'app');
		git(main, 'remote', 'set-url', 'origin', `git@github.com:${KEY.slice('github.com/'.length)}.git`);
		return main;
	}) as [string, string];
	const start = (m: Machine, root: string, id: string) => changeRecord(root, id, m.env, 'started', () => ({ id, header: { schema: 1, goal: `Of ${id}`, status: 'open', started: '2026-12-01' }, sections: [] }));
	const close = (m: Machine, root: string, title: string) => changeRecord(root, 'feat-x', m.env, title, (record) => record && { ...record, sections: [...record.sections, { title, closedAt: '2026-12-02T10:00:00.000Z', parts: new Map([['Done', title]]) }] });
	const titles = (m: Machine, root: string) => readRecord(root, 'feat-x', m.env)!.sections.map((s) => s.title);

	start(one, repos[0], 'feat-x');
	await one.synced();
	await two.synced();
	assert.deepEqual(listRecords(repos[1], two.env).map((r) => r.id), ['feat-x'], 'the Task is open on the other machine');

	start(one, repos[0], 'of-one');
	close(two, repos[1], 'On two');
	[one, two].forEach((m, i) => markActiveDay(repos[i]!, m.env, new Date(2026, 11, 3 + i)));
	writeCheckpoint(repos[0], { task: 'feat-x', trigger: 'auto', at: '2026-12-02T11:00:00.000Z', summary: 'Where one stood.' }, one.env);
	for (const m of [one, two, one]) await m.synced();
	assert.deepEqual(one.state(), two.state());
	assert.deepEqual(Object.keys(one.state().files).filter((path) => /\/(tasks|checkpoints|active-days)\//.test(path)), ['active-days/one', 'active-days/two', 'checkpoints/feat-x/20261202T110000Z-auto.md', 'tasks/feat-x.md', 'tasks/of-one.md'].map(inProject));
	assert.deepEqual([one, two].map((m, i) => [titles(m, repos[i]!), activeDays(repos[i]!, m.env, '2026-12-03').filter((day) => day < '2026-12-05')]), Array(2).fill([['On two'], ['2026-12-03', '2026-12-04']]));

	close(one, repos[0], 'One goes on');
	close(two, repos[1], 'Two goes on');
	await one.synced();
	const before = two.state();
	const { outcome, stop } = await two.sync();
	assert.deepEqual([outcome, stop?.files.map(({ path, why }) => [path, why])], ['stopped', [[inProject('tasks/feat-x.md'), 'both machines changed it']]]);
	assert.deepEqual(two.state(), before);
	assert.deepEqual([titles(one, repos[0]), titles(two, repos[1])], [['On two', 'One goes on'], ['On two', 'Two goes on']], 'each goes on with its own');
});

test('a file that one machine removed and the other changed stops, though it has no markers, and is not taken as joined by itself', async () => {
	const { one, two } = await twoMachines();
	commitHome(one.home, { remove: [join(one.home, A)] }, 'gone');
	await one.synced();
	two.write({ [A]: recordText('Changed') });
	const { stop } = await two.sync();
	assert.deepEqual(stop?.files, [{ path: A, kind: 'conflict', why: 'it was changed on this machine and removed on the other one' }]);
	assert.equal((await two.sync({ finish: true })).outcome, 'stopped');
	git(stop.dir, 'rm', '-q', '--cached', A);
	rmSync(join(stop.dir, A), { force: true });
	await two.synced({ finish: true });
	assert.ok(!existsSync(join(two.home, A)));
});

/** A record whose header gets a line from each side, at places that git joins. */
const header = (first: string, last: string) => `---\nschema: 1\n${first}type: fact\nstatus: active\nsummary: "A long summary that stands between the two"\ncreated: 2026-12-01\nconfirmed: 2026-12-01\n${last}---\n`;

test('a merge without a conflict whose result cannot be read stops in the same way, and its repair is checked', async () => {
	const { one, two } = await twoMachines();
	const path = one.path('twice');
	one.write({ [path]: header('', '') });
	await one.synced();
	await two.synced();
	one.write({ [path]: header('source: one\n', '') });
	await one.synced();
	two.write({ [path]: header('', 'source: two\n') });
	const before = two.state();
	const { outcome, stop } = await two.sync();
	assert.equal(outcome, 'stopped');
	assert.deepEqual(stop?.files.map((f) => [f.path, f.kind]), [[path, 'fault']]);
	assert.match(stop!.files[0]!.why, /not valid YAML/);
	assert.deepEqual(two.state(), before);
	assert.equal((await two.sync({ finish: true })).outcome, 'stopped', 'the same text is no repair');
	writeFileSync(join(stop!.dir, path), header('source: both\n', ''));
	await two.synced({ finish: true });
	await one.synced();
	assert.equal(one.read(path), header('source: both\n', ''));
});

test('a repair that still has the lines of a conflict is not taken, also after git add; a record about them is no conflict', async () => {
	const world = await twoMachines();
	const { one, two } = world;
	const about = recordText('What git writes', '<<<<<<< HEAD\n>>>>>>> other');
	one.write({ [one.path('about-git')]: about });
	await apart(world, STOPS['an id made twice']!);
	const { stop } = await two.sync();
	const path = stop!.files[0]!.path;
	const marked = `${recordText('One text')}<<<<<<< HEAD\n`;
	writeFileSync(join(stop!.dir, path), marked);
	git(stop!.dir, 'add', path);
	const again = await two.sync({ finish: true });
	assert.deepEqual(again.stop?.files, [{ path, kind: 'fault', why: 'it still has the lines that git puts around two texts' }]);
	writeFileSync(join(stop!.dir, path), recordText('One text'));
	await two.synced({ finish: true });
	assert.equal(two.read(one.path('about-git')), about);
});

test('a repair can be dropped, also by git merge --abort in the worktree, and the merge starts again from both texts', async () => {
	const world = await twoMachines();
	const { two } = world;
	await apart(world, STOPS['an id made twice']!);
	const { stop } = await two.sync();
	writeFileSync(join(stop!.dir, stop!.files[0]!.path), 'half a repair');
	assert.equal(await dropRepair(two.env), true);
	assert.equal(readStop(two.home), undefined);
	assert.ok(!existsSync(stop!.dir));
	assert.equal(await dropRepair(two.env), false);
	const again = await two.sync();
	assert.match(readFileSync(join(again.stop!.dir, stop!.files[0]!.path), 'utf8'), /^<{7}/m);
	git(again.stop!.dir, 'merge', '--abort');
	assert.equal((await two.sync({ finish: true })).outcome, 'stopped', 'it starts again and stops at the same file');
});

test('a second conflict with what was written during the repair stops again, and keeps the first repair', async () => {
	const world = await twoMachines();
	const { one, two } = world;
	const { path } = STOPS['an id made twice']!;
	await apart(world, STOPS['an id made twice']!);
	const first = (await two.sync()).stop!;
	two.write({ [path]: recordText('Changed again') });
	writeFileSync(join(first.dir, path), recordText('The first repair'));
	git(first.dir, 'add', path);
	const second = await two.sync({ finish: true });
	assert.equal(second.outcome, 'stopped');
	const text = readFileSync(join(second.stop!.dir, path), 'utf8');
	assert.match(text, /Changed again/);
	assert.match(text, /The first repair/);
	writeFileSync(join(second.stop!.dir, path), recordText('The second repair'));
	git(second.stop!.dir, 'add', path);
	await two.synced({ finish: true });
	await one.synced();
	assert.equal(one.read(path), recordText('The second repair'));
});

test('a file that the other machine sent and that nobody can read never becomes a live one; its repair goes to both', async () => {
	const { one, two, bare } = await twoMachines();
	const path = one.path('broken');
	one.write({ [path]: 'no header\n', [one.path('good')]: recordText('Good') });
	// As an older kalfa, or a push by hand, could have sent it.
	git(one.home, 'push', '-q', bare, 'HEAD:refs/heads/memory');
	const before = two.state();
	const { outcome, stop } = await two.sync();
	assert.equal(outcome, 'stopped');
	assert.match(stop!.files[0]!.why, /a Memory record starts with a --- YAML header ---/);
	assert.deepEqual(two.state(), before);
	writeFileSync(join(stop!.dir, path), recordText('Put right'));
	await two.synced({ finish: true });
	await one.synced();
	assert.equal(one.read(path), recordText('Put right'));
});

test('a link from the remote is no file of a Memory home', async () => {
	const { one, two, bare } = await twoMachines();
	const blob = git(one.home, 'rev-parse', `HEAD:${A}`);
	git(one.home, 'update-index', '--add', '--cacheinfo', `120000,${blob},personal/link.md`);
	git(one.home, 'commit', '-q', '-m', 'a link');
	git(one.home, 'push', '-q', bare, 'HEAD:refs/heads/memory');
	assert.match((await two.sync()).reason!, /personal\/link\.md \(it is a link or a repository/);
});

test('a file of this machine that cannot be read is sent nowhere and named where it lies, with and without a merge', async () => {
	const { one, two, tip } = await twoMachines();
	const path = join(one.home, one.path('broken'));
	writeFileSync(path, 'no header\n');
	const remote = tip();
	const refused = async () => {
		const { outcome, reason } = await one.sync();
		assert.equal(outcome, 'refused');
		assert.match(reason!, /a file in \S+ cannot be read, so it is not sent: projects\/github\.com\/o\/app\/broken\.md: .*a Memory record starts with/);
		assert.ok(!existsSync(mergeDir(one.home)));
	};
	await refused();
	assert.equal(tip(), remote);
	two.write({ [two.path('two')]: recordText('From two') });
	await two.synced();
	await refused();
	writeFileSync(path, recordText('Put right'));
	await one.synced();
});

test('a home in a newer format is not taken: the machine stays at its last state, still writes, and says to upgrade', async () => {
	const { one, two, bare } = await twoMachines();
	one.write({ 'format.yaml': `format: ${HOME_FORMAT + 1}\n`, [one.path('new')]: `---\nschema: 1\nadded: later\n---\n` });
	git(one.home, 'push', '-q', bare, 'HEAD:refs/heads/memory');
	const before = two.state();
	const { outcome, reason } = await two.sync();
	assert.equal(outcome, 'refused');
	assert.match(reason!, /the Shared home on the remote: its format \d+ is newer than this kalfa knows \(\d+\): upgrade kalfa/);
	assert.deepEqual(two.state(), before);
	two.write({ [two.path('two')]: recordText('Still writes') });
	assert.equal((await two.sync()).outcome, 'refused');
	assert.equal((await two.sync()).waiting, 1);
});

test('nothing moves while a write would be refused: a merge that someone began in the live home', async () => {
	const { one, two } = await twoMachines();
	one.write({ [one.path('one')]: recordText('From one') });
	await one.synced();
	writeFileSync(join(two.home, '.git', 'MERGE_HEAD'), `${two.state().head}\n`);
	const before = two.state();
	const { outcome, reason } = await two.sync();
	assert.equal(outcome, 'refused');
	assert.match(reason!, /unfinished merge/);
	assert.deepEqual(two.state(), before);
});

test('the live files move only from the commit they were looked at, and an edit by hand in between is kept', async () => {
	const { one, two, bare } = await twoMachines();
	one.write({ [A]: recordText('From one') });
	git(one.home, 'push', '-q', bare, 'HEAD:refs/heads/memory');
	git(two.home, 'fetch', '-q', bare, 'memory');
	const g = homeGit(two.home);
	const [from, to] = [two.state().head, git(two.home, 'rev-parse', 'FETCH_HEAD')];
	writeFileSync(join(two.home, personal('by-hand')), recordText('By hand'));
	assert.equal(moveLiveFiles(two.home, g, from, to, 1000), false);
	assert.equal(two.read(personal('by-hand')), recordText('By hand'));
	assert.notEqual(two.state().head, from, 'the edit has a commit of its own');
	assert.equal(two.read(A), recordText('A fact', 'first line\nsecond line\nthird line'));
});

/** A note of booster, which it writes without the home's lock. */
const NOTE = inProject('notes/n1.json');

/** Keeps git from staging any note of a home, as one that changes all the time does: git adds no repository without a commit. Gives back how to end it. */
function holdNotes(m: Machine): () => void {
	const held = join(m.home, inProject('notes/held'));
	git(m.home, 'init', '-q', held);
	return () => rmSync(held, { recursive: true });
}

test('a note that changes after the commit of hand edits is never written over: the sync leaves it, and the next one takes it', async () => {
	const { one, two } = await twoMachines();
	one.write({ [NOTE]: '{"text":"first"}' });
	await one.synced();
	await two.synced();
	one.write({ [NOTE]: '{"text":"of one"}', [A]: recordText('Comes with it') });
	await one.synced();
	const release = holdNotes(two);
	writeFileSync(join(two.home, NOTE), '{"text":"of two"}');
	const held = await two.sync();
	assert.equal(held.outcome, 'failed');
	assert.match(held.reason!, /the Shared home was written to during each try; the next sync goes on/);
	assert.equal(two.read(NOTE), '{"text":"of two"}');
	assert.notEqual(two.read(A), one.read(A), 'no other file moved without it');
	assert.equal(git(two.home, 'show', `HEAD:${NOTE}`), '{"text":"first"}');
	release();
	const { outcome, stop } = await two.sync();
	assert.equal(outcome, 'stopped');
	assert.deepEqual(stop?.files.map(({ path }) => path), [NOTE]);
	assert.equal(two.read(NOTE), '{"text":"of two"}');
});

test('a note that came without a commit in the place of one from the other machine stays too', async () => {
	const { one, two } = await twoMachines();
	one.write({ [NOTE]: '{"text":"of one"}' });
	await one.synced();
	holdNotes(two);
	writeFileSync(join(two.home, NOTE), '{"text":"of two"}');
	assert.equal((await two.sync()).outcome, 'failed');
	assert.equal(two.read(NOTE), '{"text":"of two"}');
});

test('a note that does not hold still holds up no sync of the rest, and what is in a note or left of one is not looked at', async () => {
	const { one, two } = await twoMachines();
	one.write({ [NOTE]: 'no JSON, as booster alone can say', [inProject('notes/about.md')]: 'no record' });
	writeFileSync(join(one.home, inProject('notes/.n2.json')), 'half');
	const release = holdNotes(one);
	one.write({ [one.path('new')]: recordText('New') });
	await one.synced();
	release();
	assert.deepEqual((await two.synced()).changed, [NOTE, inProject('notes/about.md'), one.path('new')].sort((a, b) => (a < b ? -1 : 1)));
	assert.ok(!existsSync(join(two.home, inProject('notes/.n2.json'))));
});

test('a sync that was killed while it moved the live files loses nothing: the next one brings both machines in step', async () => {
	const { one, two } = await twoMachines();
	one.write({ [A]: recordText('From one'), [one.path('one')]: recordText('New from one') });
	commitHome(one.home, { remove: [join(one.home, inProject('b.md'))] }, 'gone');
	await one.synced();
	// One of the files is moved, the commit is not.
	writeFileSync(join(two.home, A), recordText('From one'));
	mkdirSync(join(mergeDir(two.home), 'left'), { recursive: true });
	await two.synced();
	await one.synced();
	assert.deepEqual(one.state(), two.state());
	assert.deepEqual(Object.keys(two.state().files), ['format.yaml', A, one.path('one')].sort());
});

test('a push that the other side took, but whose answer never came, is seen by the next sync; one that did not arrive is made by it', async () => {
	const { one, bare, tip } = await twoMachines();
	const known = git(one.home, 'rev-parse', REMOTE_REF);
	one.write({ [one.path('new')]: recordText('New') });
	git(one.home, 'push', '-q', bare, 'HEAD:refs/heads/memory');
	assert.equal(git(one.home, 'rev-parse', REMOTE_REF), known);
	assert.equal(waitingCommits(one.home), 1);
	assert.deepEqual([(await one.synced()).sent, waitingCommits(one.home)], [0, 0]);
	git(bare, 'update-ref', 'refs/heads/memory', known);
	assert.equal((await one.synced()).sent, 1);
	assert.equal(tip(), one.state().head);
});

test('a sync within the window of the last try asks nothing, also when that try failed; a stop is still told', async () => {
	const { one, two, bare } = await twoMachines();
	git(bare, 'update-ref', 'refs/heads/away', 'memory');
	rmSync(join(bare, 'HEAD'));
	const failed = await one.sync();
	assert.equal(failed.outcome, 'failed');
	assert.equal(failed.lastSynced, undefined);
	assert.equal((await one.sync({ gapMs: 120_000 })).outcome, 'recent');
	noteState(one.home, { tried: new Date(Date.now() - 121_000).toISOString() });
	assert.equal((await one.sync({ gapMs: 120_000 })).outcome, 'failed');
	writeFileSync(join(bare, 'HEAD'), 'ref: refs/heads/memory\n');
	const { lastSynced } = await two.synced();
	assert.ok(Date.now() - Date.parse(lastSynced!) < 60_000);
	const later = await two.sync({ gapMs: 120_000 });
	assert.deepEqual([later.outcome, later.lastSynced], ['recent', lastSynced]);
});

test('a sync that is not to send takes what is new and leaves its own commits waiting', async () => {
	const { one, two, tip } = await twoMachines();
	one.write({ [one.path('one')]: recordText('From one') });
	await one.synced();
	two.write({ [two.path('two')]: recordText('From two') });
	const remote = tip();
	const result = await two.synced({ send: false });
	assert.deepEqual([result.changed, result.sent, result.waiting], [[one.path('one')], 0, 2], 'its own commit and the merge');
	assert.equal(tip(), remote);
	assert.equal((await two.synced()).sent, 2);
});

test('a sync that finds another one leaves the work to it, or waits for it when asked', async () => {
	const { one } = await twoMachines();
	const lock = (await syncLock(one.home))!;
	one.write({ [one.path('late')]: recordText('Late') });
	assert.equal((await one.sync()).outcome, 'busy');
	const waits = one.sync({ waitMs: 5_000 });
	lock.release();
	assert.equal((await waits).sent, 1);
});

test('syncs that start together end with everything sent once and the machine in step', async () => {
	const { one, two, tip } = await twoMachines();
	one.write({ [one.path('first')]: recordText('First') });
	const results = await Promise.all([one.sync(), one.sync(), one.sync()]);
	assert.deepEqual(results.map((r) => r.outcome).sort(), ['busy', 'busy', 'synced']);
	assert.equal(tip(), one.state().head);
	two.write({ [two.path('two')]: recordText('From two') });
	one.write({ [one.path('one')]: recordText('From one') });
	const both = await Promise.all([one.sync(), two.sync()]);
	assert.deepEqual(both.map((r) => r.outcome), ['synced', 'synced'], JSON.stringify(both));
	await one.synced();
	await two.synced();
	assert.deepEqual(one.state(), two.state());
});

test("nothing of the Operator's git settings changes a merge, and no hook or signature holds it up", async () => {
	const { root, one, two } = await twoMachines();
	const hooks = join(root, 'hooks');
	mkdirSync(hooks);
	for (const hook of ['pre-push', 'pre-commit', 'post-checkout', 'pre-merge-commit', 'commit-msg']) writeFileSync(join(hooks, hook), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
	writeFileSync(join(root, 'attributes'), '* merge=union\n');
	writeFileSync(join(root, 'ignore'), '*.md\n');
	const before = process.env.GIT_CONFIG_GLOBAL;
	const world = STOPS['an id made twice']!;
	await apart({ one, two }, world);
	process.env.GIT_CONFIG_GLOBAL = join(root, 'gitconfig');
	writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[core]\n\thooksPath = ${hooks}\n\tattributesFile = ${root}/attributes\n\texcludesFile = ${root}/ignore\n[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = /bin/false\n[merge]\n\tconflictStyle = diff3\n\tff = only\n[push]\n\tgpgSign = true\n[fetch]\n\tprune = true\n`);
	try {
		const { outcome, stop } = await two.sync();
		assert.equal(outcome, 'stopped', 'a merge driver of the Operator would have joined the two');
		const path = world.path;
		assert.doesNotMatch(readFileSync(join(stop!.dir, path), 'utf8'), /^\|{7}/m);
		writeFileSync(join(stop!.dir, path), world.joined);
		git(stop!.dir, 'add', '-f', path);
		writeFileSync(join(stop!.dir, two.path('renamed')), recordText('One more file of the repair'));
		await two.synced({ finish: true });
		assert.equal(two.read(two.path('renamed')), recordText('One more file of the repair'));
	} finally {
		if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
		else process.env.GIT_CONFIG_GLOBAL = before;
	}
});

test('a file that is renamed on one side and changed on the other is no silent edit of the new name', async () => {
	const { one, two } = await twoMachines();
	const text = two.read(A);
	commitHome(one.home, { remove: [join(one.home, A)], write: [{ path: join(one.home, 'personal/renamed.md'), text }] }, 'renamed');
	await one.synced();
	two.write({ [A]: text.replace('second line', 'another line') });
	const { stop } = await two.sync();
	assert.deepEqual(stop?.files.map((f) => f.path), [A]);
});

// A remote over ssh: a program named ssh, first on PATH, that answers for it.
const bin = tempDir();
writeFileSync(
	join(bin, 'ssh'),
	`#!/bin/sh
printf '%s\\n' "$*" >> "$KALFA_TEST_SSH/calls"
for command; do :; done
case "$(cat "$KALFA_TEST_SSH/mode" 2>/dev/null)" in
	refused) echo 'git@git.test: Permission denied (publickey).' >&2; exit 255 ;;
	changed) echo 'Host key verification failed.' >&2; exit 255 ;;
	gone) echo 'ssh: connect to host git.test port 22: Network is unreachable' >&2; exit 255 ;;
	hangs) echo $$ > "$KALFA_TEST_SSH/pid"; trap '' TERM; while :; do sleep 0.1; done ;;
esac
cd "$KALFA_TEST_SSH" && eval "$command"
`,
	{ mode: 0o755 },
);
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const refusedRead = async () => 'refused' as const;

async function overSsh() {
	const world = await twoMachines({ remote: 'git@git.test:remote.git', settings: '    key: /keys/memory\n' });
	process.env.KALFA_TEST_SSH = world.root;
	return { ...world, mode: (mode: string) => writeFileSync(join(world.root, 'mode'), mode), calls: () => readFileSync(join(world.root, 'calls'), 'utf8') };
}

test('a remote over ssh is reached with the key of the settings alone, and without a prompt', async () => {
	const { one, two, calls } = await overSsh();
	one.write({ [one.path('one')]: recordText('From one') });
	await one.synced({ ask: refusedRead });
	await two.synced({ ask: refusedRead });
	assert.deepEqual(one.state(), two.state());
	for (const option of ['-F /dev/null', 'IdentityFile="/keys/memory"', 'IdentitiesOnly=yes', 'IdentityAgent=none', 'BatchMode=yes', 'StrictHostKeyChecking=accept-new', `UserKnownHostsFile="${one.home}.sync/known_hosts"`]) assert.ok(calls().includes(option), option);
});

test('a remote that gives no answer, a refused key and another host key each fail with a reason and change nothing', async () => {
	const { one, mode } = await overSsh();
	one.write({ [one.path('one')]: recordText('From one') });
	const before = one.state();
	for (const [how, why] of [['refused', /the remote refused the key: it must be a key of that repository, with write access/], ['changed', /the host has another key than at the first connection/], ['gone', /Network is unreachable/]] as const) {
		mode(how);
		const { outcome, reason, waiting } = await one.sync({ ask: refusedRead });
		assert.deepEqual([outcome, waiting], ['failed', 1]);
		assert.match(reason!, why);
		assert.deepEqual(one.state(), before);
	}
});

test('a remote that hangs ends at the limit, with the ssh that git started', async () => {
	const { root, one, mode } = await overSsh();
	mode('hangs');
	const start = Date.now();
	const { outcome, reason } = await one.sync({ limitMs: 1_500 });
	const took = Date.now() - start;
	assert.equal(outcome, 'failed');
	assert.match(reason!, /the remote did not answer within 1\.5 s/);
	assert.ok(took < 1_900, `it took ${took} ms`);
	const pid = Number(readFileSync(join(root, 'pid'), 'utf8'));
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.throws(() => process.kill(pid, 0), /ESRCH/, 'ssh ignores the first word and is ended all the same');
	assert.equal((await one.sync({ limitMs: 1 })).outcome, 'failed', 'no time at all is no fault of kalfa');
	mode('');
	await one.synced({ ask: refusedRead });
});

test('a write that holds the home does not make a sync with a limit wait longer', async () => {
	const { one, two } = await twoMachines();
	one.write({ [one.path('one')]: recordText('From one') });
	await one.synced();
	const { spawn } = await import('node:child_process');
	const holder = spawn(process.execPath, ['--input-type=module', '-e', `import { withHomeLock } from ${JSON.stringify(new URL('../../src/core/memory/home-lock.ts', import.meta.url).href)}; withHomeLock(${JSON.stringify(two.home)}, () => { console.log('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000); });`], { stdio: ['ignore', 'pipe', 'ignore'] });
	await new Promise((resolve) => holder.stdout.once('data', resolve));
	const before = two.state();
	const start = Date.now();
	const { outcome, reason } = await two.sync({ limitMs: 1_000 });
	assert.ok(Date.now() - start < 1_600, `it took ${Date.now() - start} ms`);
	assert.equal(outcome, 'failed');
	assert.match(reason!, /the lock .* cannot be taken/);
	assert.deepEqual(two.state(), before);
	holder.kill('SIGKILL');
	await new Promise((resolve) => holder.once('exit', resolve));
	await two.synced();
	withHomeLock(two.home, () => undefined);
});

test('nothing is sent to a remote that did not refuse a read without a login; one refusal holds for a day, and no answer takes it away', async () => {
	const { one, tip } = await overSsh();
	const remote = tip();
	one.write({ [one.path('one')]: recordText('From one') });
	let asked = 0;
	const answers = (answer: 'refused' | 'open' | 'none') => ({ ask: async (web: string) => (asked++, assert.equal(web, 'https://git.test/remote.git'), answer) });
	const none = await one.sync(answers('none'));
	assert.equal(none.outcome, 'failed');
	assert.match(none.reason!, /could not show that the remote is private/);
	const open = await one.sync(answers('open'));
	assert.equal(open.outcome, 'refused');
	assert.match(open.reason!, /it is not private, and nothing is sent/);
	assert.equal(tip(), remote);

	await one.synced(answers('refused'));
	assert.equal(asked, 3);
	const again = async (answer: Parameters<typeof answers>[0]): Promise<SyncResult> => {
		one.write({ [one.path('one')]: recordText(`Again ${asked} ${answer} ${Math.random()}`) });
		return one.sync(answers(answer));
	};
	assert.equal((await again('open')).outcome, 'synced', 'it is not asked again the same day');
	assert.equal(asked, 3);
	const old = () => noteState(one.home, { private: { ...readState(one.home).private!, at: new Date(Date.now() - 25 * 3_600_000).toISOString() } });
	old();
	assert.equal((await again('none')).outcome, 'synced');
	assert.equal(asked, 4);
	assert.equal((await again('open')).outcome, 'refused');
	assert.equal((await again('none')).outcome, 'failed', 'the proof is gone');
});

test('a remote that moves between the fetch and the push is merged and pushed again', async () => {
	const { one, two } = await overSsh();
	one.write({ [one.path('one')]: recordText('From one') });
	two.write({ [two.path('two')]: recordText('From two') });
	const meanwhile = async () => {
		if (two.state().head !== git(two.home, 'rev-parse', REMOTE_REF)) await two.synced({ ask: refusedRead });
		return 'refused' as const;
	};
	const { changed } = await one.synced({ ask: meanwhile });
	assert.deepEqual(changed, [two.path('two')]);
	await two.synced({ ask: refusedRead });
	assert.deepEqual(one.state(), two.state());
});

test('the push that makes the branch asks for a new proof and scans the whole history; a finding stops it without the secret', async () => {
	const { one, bare } = await overSsh();
	git(bare, 'update-ref', '-d', 'refs/heads/memory');
	noteState(one.home, { private: { remote: 'git@git.test:remote.git', at: new Date().toISOString() } });
	assert.match((await one.sync({ ask: async () => 'none' })).reason!, /could not show that the remote is private/, 'a proof from before is not enough');
	assert.equal(git(bare, 'for-each-ref'), '');
	const token = githubToken();
	one.write({ [one.path('secret')]: recordText('A key', token) });
	one.write({ [one.path('secret')]: recordText('No key') });
	const { outcome, reason } = await one.sync({ ask: refusedRead });
	assert.equal(outcome, 'refused');
	assert.match(reason!, /the secret scan stops the first push: projects\/github\.com\/o\/app\/secret\.md in commit [0-9a-f]{10}, line \d+ \(github\)/);
	assert.ok(!reason!.includes(token));
	assert.equal(git(bare, 'for-each-ref'), '');
});

test('a machine that does not sync does nothing: no Module, no remote, no list; a repository cannot change that', async () => {
	const { one, tip } = await twoMachines();
	one.write({ [one.path('one')]: recordText('From one') });
	const [before, remote] = [one.state(), tip()];
	const config = join(one.env.HOME!, '.config', 'kalfa', 'config.yaml');
	const text = readFileSync(config, 'utf8');
	for (const off of [text.replace('modules: [sync]', 'modules: []'), text.replace(/settings:[^]*/, ''), text.replace(/sync-list: .*\n/, '')]) {
		writeFileSync(config, off);
		assert.deepEqual(await syncHome(one.env), { outcome: 'off', changed: [], sent: 0, waiting: 0 });
	}
	writeFileSync(config, text.replace(/remote: .*/, 'remote: https://example.org/o/r'));
	const wrong = await syncHome(one.env);
	assert.equal(wrong.outcome, 'refused');
	assert.match(wrong.reason!, /give the ssh URL of the private repository/);
	assert.deepEqual([one.state(), tip()], [before, remote]);
	assert.ok(!existsSync(`${one.home}.sync`), 'not even a folder of its own');
});

test('a home with another beginning is not joined', async () => {
	const { one, two, bare } = await twoMachines();
	git(one.home, 'checkout', '-q', '--orphan', 'other');
	git(one.home, 'commit', '-q', '-m', 'another beginning');
	git(one.home, 'push', '-q', '-f', bare, 'HEAD:refs/heads/memory');
	const before = two.state();
	const { outcome, reason } = await two.sync();
	assert.equal(outcome, 'failed');
	assert.match(reason!, /no beginning in common/);
	assert.deepEqual(two.state(), before);
});

test('what differs between two commits is named with its blob, and a removed file without one', async () => {
	const { one } = await twoMachines();
	const from = one.state().head;
	commitHome(one.home, { remove: [join(one.home, A)], write: [{ path: join(one.home, 'personal/with blank ü.md'), text: recordText('x') }] }, 'both');
	const changes = changesBetween(homeGit(one.home), from, 'HEAD');
	assert.deepEqual(changes.map(({ path, blob }) => [path, blob !== undefined]), [[A, false], ['personal/with blank ü.md', true]]);
	assert.equal(changesBetween(homeGit(one.home), undefined, 'HEAD').length, Object.keys(filesOf(one.home)).length);
	assert.ok(readdirSync(one.home).length);
});
