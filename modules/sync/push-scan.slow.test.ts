// The secret scan of what leaves a Shared home (ADR 0004): a value in a file, in
// a message or in a commit that was put right later sends nothing of the branch,
// while what comes in and the unfinished code go on; the Operator's own
// `kalfa sync now` then sends the work, and no object of the remote has the value.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { captureIo, tempDir } from '../../test/helpers.ts';
import { runApart } from './background.ts';
import { noteTurn } from './checkout-store.ts';
import { everyObject, type Place, twoPlaces } from './code-fixtures.ts';
import { MACHINES } from './machines.ts';
import { githubToken } from './made-up-secrets.ts';
import { BRANCH, REMOTE_REF } from './remote-home.ts';
import { waitingCommits } from './sync.ts';
import { filesOf, git, inProject, type Machine, personal, recordText, twoMachines } from './sync-fixtures.ts';
import { exportDir, mergeDir, noteState, readState } from './sync-folder.ts';

// The session host of the machine that runs the tests is not asked.
const bin = tempDir();
writeFileSync(join(bin, 'booster'), '#!/bin/sh\necho \'{"projects":[]}\'\n', { mode: 0o755 });
process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;

const TOKEN = githubToken();

async function kalfa({ env }: Machine, args: string[], { cwd = dirname(env.HOME!), stdin = '' } = {}): Promise<{ code: number; out: string; err: string }> {
	const io = captureIo(cwd, env, stdin);
	const code = await main(args, io);
	return { code, out: io.stdout.join('\n'), err: io.stderr.join('\n') };
}

/** What the end of a turn in the clone of the machine starts in the background. */
async function turnEnds(place: Machine & { app?: string }): Promise<void> {
	if (place.app) noteTurn(place.home, place.app);
	await runApart(place.env, 'now', { after: () => undefined, hostOf: () => undefined });
}

const byHand = ({ home }: Machine, path: string, change: (text: string) => string) => writeFileSync(join(home, path), change(readFileSync(join(home, path), 'utf8')));
const commits = ({ home }: Machine, range = 'HEAD') => git(home, 'rev-list', '--reverse', range).split('\n').filter(Boolean);
/** The commits that wait, by the first words of their messages. */
const waiting = ({ home }: Machine) => git(home, 'log', '--reverse', '--topo-order', '--format=%s', `${REMOTE_REF}..HEAD`).split('\n').filter(Boolean);
const index = ({ home }: Machine) => git(home, 'ls-files', '-s');

const GIT_HERE = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();

/** Runs `work` with a git in front of the real one that commits `text` as a file of the home, once, right before its first command with `word`. */
async function withWriteAt<T>({ home }: Machine, word: string, path: string, text: string, work: () => Promise<T>): Promise<T> {
	const dir = tempDir();
	writeFileSync(join(dir, 'text'), text);
	const git = `'${GIT_HERE}' -C '${home}' -c user.name=t -c user.email=t@localhost -c commit.gpgsign=false`;
	const write = `touch '${dir}/done'; cp '${dir}/text' '${home}/${path}'; ${git} add -A '${path}'; ${git} commit -q -m meanwhile`;
	writeFileSync(join(dir, 'git'), `#!/bin/sh\ncase "$*" in *"${word} "*) if [ ! -e '${dir}/done' ]; then ${write}; fi ;; esac\nexec '${GIT_HERE}' "$@"\n`, { mode: 0o755 });
	const { PATH } = process.env;
	process.env.PATH = `${dir}${delimiter}${PATH}`;
	try {
		return await work();
	} finally {
		process.env.PATH = PATH;
		assert.ok(existsSync(join(dir, 'done')), `git ran no ${word}`);
	}
}

/** One place for a value each: how it gets there, how a finding names it, and how it is put right. */
const PLACES: Record<string, { put: (one: Place) => Promise<void> | void; named: string; right?: (one: Place) => void }> = {
	'a record': {
		put: (one) => one.write({ [one.path('key')]: recordText('A key', `first\nthe key is ${TOKEN}`) }),
		named: `${inProject('key.md')}, line 11 (github)`,
		right: (one) => byHand(one, one.path('key'), (text) => text.replace(TOKEN, '(in the vault)')),
	},
	'a Section': {
		async put(one) {
			for (const [args, stdin] of [[['planner', 'task', 'start', '--done-when', 'it is done', '--task', 'feat-x', 'The goal'], ''], [['planner', 'section', 'close', 'One', '--task', 'feat-x'], `**Done:** Used ${TOKEN}.\n**Next:** Nothing.\n`]] as const) {
				const { code, err } = await kalfa(one, [...args], { cwd: one.app, stdin });
				assert.equal(code, 0, err);
			}
		},
		named: `${inProject('tasks/feat-x.md')}, line \\d+ (github)`,
		right: (one) => byHand(one, inProject('tasks/feat-x.md'), (text) => text.replace(TOKEN, 'a key')),
	},
	'a card of booster': {
		put(one) {
			mkdirSync(join(one.home, inProject('notes')), { recursive: true });
			writeFileSync(join(one.home, inProject('notes/card.md')), `# A card\n\n${TOKEN}\n`);
		},
		named: `${inProject('notes/card.md')}, line 3 (github)`,
		right: (one) => byHand(one, inProject('notes/card.md'), (text) => text.replace(TOKEN, 'a key')),
	},
	'a message': {
		put: (one) => one.write({ [one.path('proved')]: recordText('A fact') }, `confirm proved: it works with ${TOKEN}`),
		named: 'the message in commit [0-9a-f]{10}, line 1 (github)',
	},
};

const pattern = (text: string) => new RegExp(text.replace(/[().]/g, (sign) => `\\${sign}`));

test('a value in a record, a Section, a card or a message sends nothing of the branch; what comes in, the state of the machine and its code go on; once it is out, kalfa sync now sends the work without it', async () => {
	const { one, two, bare, origin, tip } = await twoPlaces();
	for (const [what, { put, named, right }] of Object.entries(PLACES)) {
		const word = what.replace(/ /g, '-').toLowerCase();
		one.write({ [one.path(`before-${word}`)]: recordText(`Before ${what}`) });
		const before = one.state().head;
		await put(one);
		one.write({ [one.path(`after-${word}`)]: recordText(`After ${what}`) });
		two.write({ [two.path(`other-${word}`)]: recordText('From the other machine') });
		await two.synced();
		const remote = tip();
		writeFileSync(join(one.app, 'a.txt'), `not finished with ${what}\n`);
		await turnEnds(one);

		assert.equal(tip(), remote, what);
		assert.ok(existsSync(join(one.home, one.path(`other-${word}`))), `${what}: what the other machine sent is here`);
		assert.ok(everyObject(bare, origin).includes(`not finished with ${what}`), `${what}: the code went out`);
		assert.ok(git(bare, 'for-each-ref', '--format=%(refname)').includes(`${MACHINES}one`), what);
		const { unsent, wayOut, fault } = readState(one.home);
		assert.equal(fault, undefined);
		assert.match(unsent!, /^the secret scan found what must not leave this machine: /);
		assert.match(unsent!, pattern(named));
		assert.match(wayOut!, right ? /^Take the value out of the file.*Then kalfa sync now sends what waits/ : /^It is in no file any more: kalfa sync now makes/);

		if (right) {
			right(one);
			await turnEnds(one);
			assert.equal(tip(), remote, `${what}: the commits from before still have it, and a background run joins none`);
			assert.match(readState(one.home).unsent!, /in commit [0-9a-f]{10}, line \d+ \(github\)/);
		}
		const [files, staged] = [filesOf(one.home), index(one)];
		const { code, out, err } = await kalfa(one, ['sync', 'now']);
		assert.deepEqual([code, err], [0, ''], what);
		assert.match(out, /^\d+ commits that waited are one now, without what the secret scan found there\. git keeps the old text on this machine for a month or more[^\n]*\nThe Shared home is in step: \d commits went to the remote$/);
		assert.deepEqual([filesOf(one.home), index(one)], [files, staged], `${what}: no file changes`);
		assert.equal(tip(), one.state().head);
		for (const commit of [before, remote]) assert.ok(commits(one).includes(commit), `${what}: a commit from before the value, and what the remote had, stay`);
		assert.equal(readState(one.home).unsent, undefined);
		await two.synced();
		assert.deepEqual(two.state(), one.state());
		const sent = everyObject(bare, origin);
		assert.ok(sent.includes(`After ${what}`) && !sent.includes(TOKEN), what);
		assert.ok(!JSON.stringify([one, two].map(({ home }) => readState(home))).includes(TOKEN));
	}
});

test('a value that was taken out again before any push is found in its commit, and only kalfa sync now joins the commits from there on', async () => {
	const { one, two, bare, tip } = await twoMachines();
	const remote = tip();
	const path = one.path('key');
	one.write({ [one.path('a-first')]: recordText('A clean one') });
	one.write({ [path]: recordText('A key', TOKEN) });
	one.write({ [path]: recordText('No key') });
	const another = githubToken('another');
	one.write({ [one.path('b-second')]: recordText('A second key', another) });
	one.write({ [one.path('b-second')]: recordText('No second key') });
	const before = one.state();
	for (let turn = 0; turn < 2; turn++) await turnEnds(one);
	assert.equal((await kalfa(one, ['sync', 'away'])).code, 1);
	assert.deepEqual([one.state(), tip()], [before, remote], 'neither a background run nor kalfa sync away changes a commit');
	const named = ([file, at]: [string, number]) => `${file} in commit ${commits(one).at(at)!.slice(0, 10)}, line 10 (github)`;
	assert.equal(readState(one.home).unsent, `the secret scan found what must not leave this machine: ${([[one.path('b-second'), -2], [path, -4]] as [string, number][]).map(named).join('; ')}`);

	assert.match((await kalfa(one, ['sync', 'now'])).out, /^4 commits that waited are one now/);
	assert.deepEqual(one.state().files, before.files);
	assert.equal(git(one.home, 'log', '--format=%s', `${remote}..HEAD`), '4 commits without what the secret scan found in them\none writes');
	assert.equal(tip(), one.state().head);
	for (const token of [TOKEN, another]) assert.ok(!everyObject(bare, bare).includes(token));
	assert.ok(everyObject(join(one.home, '.git'), join(one.home, '.git')).includes(TOKEN), 'the old text is still in the objects of this machine, as kalfa sync now says');
	assert.equal(git(one.home, 'fsck', '--no-dangling', '--connectivity-only'), '');
	await two.synced();
	assert.deepEqual(two.state(), one.state());
});

test('a false alarm with the comment on its line goes out, also when the commit before has it without one; its file can change later', async () => {
	const { one, two, tip } = await twoMachines();
	const path = one.path('example');
	const waived = `an example: ${TOKEN} <!-- secretlint-disable-line -->`;
	one.write({ [path]: recordText('An example', waived) });
	await turnEnds(one);
	assert.equal(tip(), one.state().head, 'nothing to join, nothing to say');
	one.write({ [path]: recordText('An example', `${waived}\nand more`) });
	await turnEnds(one);
	assert.equal(tip(), one.state().head);

	one.write({ [one.path('late')]: recordText('Another', `an example: ${TOKEN}`) });
	byHand(one, one.path('late'), (text) => text.replace(TOKEN, `${TOKEN} <!-- secretlint-disable-line -->`));
	await turnEnds(one);
	assert.notEqual(tip(), one.state().head);
	assert.equal((await kalfa(one, ['sync', 'now'])).code, 0);
	await two.synced();
	assert.deepEqual(two.state(), one.state());
});

test('a session start, doctor, kalfa sync now and kalfa sync away say the same of a finding: file, line and rule, and the way out, never the text', async () => {
	const { one } = await twoPlaces();
	one.write({ [one.path('key')]: recordText('A key', TOKEN) });
	await turnEnds(one);
	noteState(one.home, { tried: new Date(Date.now() - 3 * 60_000).toISOString() });
	const payload = JSON.stringify({ session_id: 's', transcript_path: join(one.app, 'none.jsonl'), cwd: one.app, hook_event_name: 'SessionStart', source: 'startup' });
	const start = JSON.parse((await kalfa(one, ['setup', 'hook', 'claude', 'session.start'], { cwd: one.app, stdin: payload })).out);
	const said = {
		'the session start': start.hookSpecificOutput.additionalContext,
		'what the Operator sees of it': start.systemMessage,
		doctor: (await kalfa(one, ['setup', 'doctor'], { cwd: one.app })).out,
		'kalfa sync now': (await kalfa(one, ['sync', 'now'], { cwd: one.app })).err,
		'kalfa sync away': (await kalfa(one, ['sync', 'away'], { cwd: one.app })).err,
	};
	const { unsent, wayOut } = readState(one.home);
	for (const [where, text] of Object.entries(said)) {
		assert.ok(text.includes(`the secret scan found what must not leave this machine: ${one.path('key')}, line 10 (github)`), `${where}: ${text}`);
		assert.ok(text.includes(unsent) && text.includes(wayOut), where);
		assert.ok(!text.includes(TOKEN), where);
	}
	assert.match(said.doctor, /^\s*Shared home: last synced .*; 1 commit waits here, because the last push did not go through: the secret scan found .*, with the value in no commit\.$/m);
});

test('a merge among the commits that wait stays one of both sides; a conflict that was repaired too', async () => {
	const { one, two, bare, tip } = await twoMachines();
	const [path, same] = [one.path('key'), one.path('same')];
	for (const text of ['From two', 'From two again']) {
		one.write({ [path]: recordText('A key', `${text}\n${TOKEN}`) });
		two.write({ [two.path(text.replace(/ /g, '-').toLowerCase())]: recordText(text) });
		await two.synced();
		await turnEnds(one);
	}
	two.write({ [same]: recordText('The text of two') });
	await two.synced();
	one.write({ [same]: recordText('The text of one') });
	await turnEnds(one);
	const dir = mergeDir(one.home);
	writeFileSync(join(dir, same), recordText('The text of both'));
	git(dir, 'add', same);
	byHand(one, path, (text) => text.replace(TOKEN, 'gone'));
	const remote = tip();
	const { code, out } = await kalfa(one, ['sync', 'now']);
	assert.equal(code, 0, out);
	assert.match(out, /commits that waited are one now/);
	assert.deepEqual(waiting(one), []);
	assert.equal(tip(), one.state().head);
	assert.equal(git(one.home, 'log', '-1', '--format=%P'), remote, 'what is at the remote already is the one commit that it stands on');
	assert.equal(one.read(same), recordText('The text of both'));
	assert.ok(!everyObject(bare, bare).includes(TOKEN));
	await two.synced();
	assert.deepEqual(two.state(), one.state());
});

test('a home whose remote has no branch yet goes out without the value, also when its first commit has it', async () => {
	for (const inFirst of [false, true]) {
		const { one, bare } = await twoMachines();
		git(bare, 'update-ref', '-d', `refs/heads/${BRANCH}`);
		const first = commits(one)[0]!;
		if (inFirst) {
			git(one.home, 'checkout', '-q', '--orphan', 'made-again');
			writeFileSync(join(one.home, personal('key')), recordText('A key', TOKEN));
			git(one.home, 'add', '-A');
			git(one.home, 'commit', '-q', '-m', 'a first commit');
		} else one.write({ [personal('key')]: recordText('A key', TOKEN) });
		await turnEnds(one);
		assert.equal(git(bare, 'for-each-ref', 'refs/heads'), '');
		byHand(one, personal('key'), (text) => text.replace(TOKEN, 'gone'));
		assert.equal((await kalfa(one, ['sync', 'now'])).code, 0);
		assert.equal(git(bare, 'rev-parse', BRANCH), one.state().head);
		assert.equal(commits(one).length, inFirst ? 1 : 2);
		assert.equal(commits(one)[0] === first, !inFirst, 'the beginning that other machines have stays when it is clean');
		assert.ok(!everyObject(bare, bare).includes(TOKEN));
	}
});

test('a remote that lost its branch gets the whole history scanned, also what it had before', async () => {
	const { one, bare } = await twoMachines();
	one.write({ [one.path('old')]: recordText('An old one', TOKEN) });
	one.write({ [one.path('old')]: recordText('An old one') });
	// As if a kalfa that did not know the rule yet had sent them.
	git(one.home, 'update-ref', REMOTE_REF, 'HEAD');
	one.write({ [one.path('new')]: recordText('A new one') });
	git(bare, 'update-ref', '-d', `refs/heads/${BRANCH}`);
	assert.match((await kalfa(one, ['sync', 'now'])).err, /old\.md in commit [0-9a-f]{10}, line 10 \(github\)/);
	assert.equal(git(bare, 'for-each-ref', 'refs/heads'), '');
	assert.equal((await kalfa(one, ['sync', 'now'])).code, 0);
	assert.ok(!everyObject(bare, bare).includes(TOKEN));
});

test('commits that the remote took without an answer are never made anew', async () => {
	const { one, two, bare, tip } = await twoMachines();
	one.write({ [one.path('taken')]: recordText('Taken') });
	const before = git(one.home, 'rev-parse', REMOTE_REF);
	await one.synced();
	git(one.home, 'update-ref', REMOTE_REF, before);
	const taken = tip();
	one.write({ [one.path('taken')]: recordText('Taken', TOKEN) });
	one.write({ [one.path('taken')]: recordText('Taken and changed') });
	assert.match((await kalfa(one, ['sync', 'now'])).out, /^2 commits that waited are one now[^\n]*\nThe Shared home is in step: 1 commit went to the remote$/);
	assert.equal(git(bare, 'rev-parse', `${BRANCH}^`), taken);
	await two.synced();
	assert.deepEqual(two.state(), one.state());
});

test('what is written while the commits are joined stays: a commit starts the join again, and a note without a commit is as it was', async () => {
	const { one, bare } = await twoMachines();
	const path = one.path('key');
	one.write({ [path]: recordText('A key', TOKEN) });
	byHand(one, path, (text) => text.replace(TOKEN, 'gone'));
	// A repository in the place of a note stands for one that does not hold still: no commit takes it.
	const note = join(one.home, inProject('notes/card.md'));
	mkdirSync(dirname(note), { recursive: true });
	writeFileSync(join(dirname(note), '.card.md'), 'not finished\n');
	const { code, err } = await withWriteAt(one, 'commit-tree', one.path('meanwhile'), recordText('Meanwhile'), () => kalfa(one, ['sync', 'now']));
	assert.deepEqual([code, err], [0, '']);
	assert.equal(git(bare, 'show', `${BRANCH}:${one.path('meanwhile')}`), recordText('Meanwhile').trim());
	assert.equal(readFileSync(join(dirname(note), '.card.md'), 'utf8'), 'not finished\n');
	assert.equal(waitingCommits(one.home), 0);
	assert.ok(!everyObject(bare, bare).includes(TOKEN));
});

test('kalfa sync export refuses a file with the value in the same words; kalfa sync now clears the way also without a network, and the other machine takes the bundle', async () => {
	const { root, one, two, bare } = await twoMachines();
	const path = one.path('key');
	one.write({ [path]: recordText('A key', TOKEN) });
	const file = join(root, 'home.bundle');
	const refused = await kalfa(one, ['sync', 'export', 'home.bundle'], { cwd: root });
	assert.equal(refused.code, 1);
	assert.ok(refused.err.includes(`the secret scan found what must not leave this machine, so nothing was written: ${path}, line 10 (github). Take the value out of the file`), refused.err);
	assert.ok(!refused.err.includes(TOKEN));
	assert.ok(!existsSync(file));
	byHand(one, path, (text) => text.replace(TOKEN, 'gone'));
	assert.match((await kalfa(one, ['sync', 'export', 'home.bundle'], { cwd: root })).err, /in commit [0-9a-f]{10}, line 10 \(github\)\. It is in no file any more: kalfa sync now/);
	assert.ok(!existsSync(file));

	// Its settings make the remote one that nothing can be read from.
	const config = readFileSync(join(bare, 'config'), 'utf8');
	writeFileSync(join(bare, 'config'), config.replace(/(repositoryformatversion = )\d/, '$19'));
	const { code, err } = await kalfa(one, ['sync', 'now']);
	assert.equal(code, 1);
	assert.match(err, /^2 commits that waited are one now[^\n]*\nThe sync did not come to its end: /);
	const late = await withWriteAt(one, 'worktree add', one.path('late'), recordText('After the scan', TOKEN), () => kalfa(one, ['sync', 'export', 'home.bundle'], { cwd: root }));
	assert.equal(late.code, 0, late.err);
	assert.ok(!existsSync(exportDir(one.home)));
	assert.equal(git(one.home, 'worktree', 'list', '--porcelain').match(/^worktree /gm)?.length, 1);
	const opened = join(root, 'opened.git');
	git(root, 'clone', '-q', '--bare', file, opened);
	assert.ok(!everyObject(opened, opened).includes(TOKEN));
	writeFileSync(join(bare, 'config'), config);
	assert.equal((await kalfa(two, ['sync', 'import', file])).code, 0);
	assert.equal(two.read(path), one.read(path));
});

test('on a machine whose remote is off, kalfa sync now joins the commits for the export', async () => {
	const { root, one } = await twoMachines();
	const config = join(one.env.HOME!, '.config', 'kalfa', 'config.yaml');
	writeFileSync(config, readFileSync(config, 'utf8').replace('modules: [sync]', 'modules: []'));
	one.write({ [one.path('key')]: recordText('A key', TOKEN) });
	one.write({ [one.path('key')]: recordText('No key') });
	assert.equal((await kalfa(one, ['sync', 'export', 'home.bundle'], { cwd: root })).code, 1);
	const { code, out } = await kalfa(one, ['sync', 'now']);
	assert.equal(code, 0);
	assert.match(out, /^2 commits that waited are one now[^\n]*\nThis machine has no remote, so nothing was sent or fetched/);
	assert.equal((await kalfa(one, ['sync', 'export', 'home.bundle'], { cwd: root })).code, 0);
});

/** git in front of the real one: it counts the commands that change the home or the remote, and ends kalfa before the one that `at` names. */
const GIT = `#!/bin/sh
real=$(cat "$KALFA_TEST_KILL/git")
case "$*" in
	*" commit "*) word=commit ;;
	*" commit-tree "*) word=commit-tree ;;
	*" update-ref "*) word=update-ref ;;
	*" push "*) word=push ;;
	*) exec "$real" "$@" ;;
esac
echo "$word" >> "$KALFA_TEST_KILL/calls"
[ "$(($(wc -l < "$KALFA_TEST_KILL/calls")))" = "$(cat "$KALFA_TEST_KILL/at")" ] || exec "$real" "$@"
kill -9 "$PPID"
`;

const SYNC = `
import { main } from ${JSON.stringify(new URL('../../src/cli/main.ts', import.meta.url).href)};
process.exitCode = await main(['sync', 'now'], { cwd: process.cwd(), env: process.env, out: console.log, err: console.error });
`;

test('a kalfa sync now that is killed at any step of the join leaves the files as they are and sends nothing of the value, and the same command ends it', async () => {
	const { root, one, bare } = await twoMachines();
	one.write({ [one.path('clean')]: recordText('A clean one') });
	one.write({ [one.path('key')]: recordText('A key', TOKEN) });
	byHand(one, one.path('key'), (text) => text.replace(TOKEN, 'gone'));
	const files = filesOf(one.home);
	const kill = join(root, 'kill');
	mkdirSync(join(kill, 'bin'), { recursive: true });
	writeFileSync(join(kill, 'git'), GIT_HERE);
	writeFileSync(join(kill, 'bin', 'git'), GIT, { mode: 0o755 });
	const copies = [dirname(one.home), bare].map((dir, i) => ({ dir, copy: join(root, `as-before-${i}`) }));
	for (const { dir, copy } of copies) cpSync(dir, copy, { recursive: true, preserveTimestamps: true });
	const run = (at: number) => {
		for (const [name, text] of Object.entries({ at: `${at}\n`, calls: '' })) writeFileSync(join(kill, name), text);
		// The machine's own environment alone: what runs the tests can name another place for the settings.
		const { signal, status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', SYNC], { cwd: root, env: { ...one.env, PATH: `${join(kill, 'bin')}${delimiter}${process.env.PATH}`, KALFA_TEST_KILL: kill }, encoding: 'utf8' });
		return { killed: signal === 'SIGKILL', status, stderr, calls: readFileSync(join(kill, 'calls'), 'utf8').split('\n').filter(Boolean) };
	};
	const holds = (what: string) => {
		assert.deepEqual(filesOf(one.home), files, what);
		assert.equal(git(one.home, 'status', '--porcelain'), '', what);
		assert.equal(git(bare, 'rev-parse', BRANCH), one.state().head, what);
		assert.equal(git(bare, 'rev-list', '--count', BRANCH), '3', what);
		assert.ok(!everyObject(bare, bare).includes(TOKEN), what);
	};
	const whole = run(0);
	assert.equal(whole.status, 0, whole.stderr);
	holds('a run that nothing stopped');
	// The hand edit, the joined commit, its place in the home, the push, and the note that the remote has it.
	const steps = ['commit', 'commit-tree', 'update-ref', 'push', 'update-ref'];
	assert.deepEqual(whole.calls.slice(0, steps.length), steps);
	for (const [i, step] of steps.entries()) {
		const what = `killed before git ${step}, command ${i + 1}`;
		for (const { dir, copy } of copies) {
			rmSync(dir, { recursive: true });
			cpSync(copy, dir, { recursive: true, preserveTimestamps: true });
		}
		assert.ok(run(i + 1).killed, what);
		assert.deepEqual(filesOf(one.home), files, what);
		await turnEnds(one);
		assert.ok(!everyObject(bare, bare).includes(TOKEN), what);
		assert.equal((await kalfa(one, ['sync', 'now'])).code, 0, what);
		holds(what);
	}
});
