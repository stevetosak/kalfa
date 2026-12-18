// What the secret scan says of the commits of a Shared home before they leave
// the machine (ADR 0004), and how a person sends them once the value is out of
// the files. A commit keeps what a later one took away, so the commits from the
// first one with a finding on become one, with the files as they are. The
// commits before it stay: the scan had nothing to say of them, so the remote
// can have them already.
import { changeWithin } from '../../src/core/memory/home-lock.ts';
import type { Git } from './git-run.ts';
import { linesOf } from './git-run.ts';
import { commitOf } from './home-git.ts';
import { scanCommits } from './scan-commits.ts';
import { scanForSecrets, type SecretFinding } from './secret-scan.ts';

const findingLines = (findings: readonly SecretFinding[]): string => findings.map(({ file, line, rule }) => `${file}, line ${line} (${rule})`).join('; ');

/** What every place says of a finding, in the middle of a sentence: the file, the line and the rule, never the text. `stopped`: what did not happen. */
export const secretsFound = (findings: readonly SecretFinding[], stopped = ''): string => `the secret scan found what must not leave this machine${stopped && `, so ${stopped}`}: ${findingLines(findings)}`;

/** How a finding in a file is put right, as the start of a sentence. */
export const CLEAN_FILE = 'Take the value out of the file, or end a line that holds no secret with the comment secretlint-disable-line';

/** Why commits cannot leave. */
export interface Held {
	findings: SecretFinding[];
	/** What a person does about it. */
	wayOut: string;
	/** The commit that takes the place of `commits` others; none while a file still has a finding. */
	joined?: { commit: string; commits: number };
}

/** The commits from those in `found` on, and the ones that they stand on. */
function commitsFrom(git: Git, found: ReadonlySet<string>, head: string, not: readonly string[]): { commits: Set<string>; base: string[] } {
	const commits = new Set<string>();
	const base = new Set<string>();
	for (const row of linesOf(git.run(['rev-list', '--topo-order', '--reverse', '--parents', head, '--not', ...not]))) {
		const [commit, ...parents] = row.split(' ') as [string, ...string[]];
		if (!found.has(commit) && !parents.some((parent) => commits.has(parent))) continue;
		commits.add(commit);
		for (const parent of parents) if (!commits.has(parent)) base.add(parent);
	}
	// One that another one has in it already is no parent of its own.
	return { commits, base: base.size > 1 ? linesOf(git.run(['merge-base', '--independent', ...base])) : [...base] };
}

/** One commit with the files of `head` in the place of `count` others. No ref names it yet, and the same commits give the same one. */
function joinedCommit(git: Git, head: string, count: number, base: readonly string[]): string {
	const at = git.run(['log', '-1', '--format=%cI', head]).trim();
	const message = `${count} commit${count === 1 ? '' : 's'} without what the secret scan found in ${count === 1 ? 'it' : 'them'}`;
	return git
		.with({ GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at })
		.run(['commit-tree', `${head}^{tree}`, ...base.flatMap((parent) => ['-p', parent]), '-m', message])
		.trim();
}

/** Scans what the commits up to `head` add to `known`, the last one that the remote has, or to nothing without it. Nothing when they can leave. */
export async function scanOutgoing(git: Git, home: string, head: string, known: string | undefined): Promise<Held | undefined> {
	const not = known ? [known] : [];
	const { findings, found } = await scanCommits(git, { tips: [head], not }, scanForSecrets);
	if (!findings.length) return undefined;
	const { commits, base } = commitsFrom(git, found, head, not);
	const commit = joinedCommit(git, head, commits.size, base);
	// Whether the files have it still: the ones of `head` against what is clean or at the remote.
	const { findings: inFiles } = await scanCommits(git, { tips: [commit], not: base, edits: commit }, scanForSecrets);
	if (inFiles.length) return { findings: inFiles, wayOut: `${CLEAN_FILE} (the files are in ${home}). Then kalfa sync now sends what waits, with the value in no commit` };
	return { findings, wayOut: 'It is in no file any more: kalfa sync now makes the commits from there on into one without it, and sends that', joined: { commit, commits: commits.size } };
}

/** Puts the joined commit in the place of `head`, for at most `waitMs` of waiting for the home's lock; the files and the index stay as they are. False when a write came first. */
export function putJoined(git: Git, home: string, head: string, commit: string, waitMs: number): boolean {
	return changeWithin(home, waitMs, () => {
		if (commitOf(git, 'HEAD') !== head) return false;
		git.run(['update-ref', '-m', 'kalfa sync', 'HEAD', commit, head]);
		return true;
	});
}
