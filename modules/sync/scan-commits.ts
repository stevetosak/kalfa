// The secret scan of commits: the lines each one adds and its message, which is
// all the text that a push of them sends and the other side does not have.
import type { Git } from './git-run.ts';
import type { ScanText, SecretFinding, SecretScanner } from './secret-scan.ts';

/** What one commit adds to a file, or its message. */
interface CommitText extends ScanText {
	commit: string;
	/** None for a message. */
	path?: string;
}

/** What the patches of some commits add, and the files for which git itself keeps only a pointer. */
export interface AddedText {
	texts: CommitText[];
	/** Paths of git-lfs files. */
	lfs: string[];
	submodules: string[];
}

/** The first line that a new pointer of git-lfs adds, and that a changed one does. */
const LFS_POINTER = /^(?:version https:\/\/git-lfs\.github\.com\/spec\/|oid sha256:[0-9a-f]{64}$)/;
/** Before each commit's patch; no line inside a patch's hunk starts with a letter. */
const COMMIT = 'commit:';

/**
 * Reads `git log -p -U0` with `commit:<hash>` before each patch. Inside a hunk
 * every line starts with a blank, `+`, `-` or `\`, and no other line of a patch
 * does, but for the two that name its file, which come before its first hunk.
 * The patch of a merge has one such column per parent.
 */
function addedText(log: string, nameCommit: (hash: string) => string): AddedText {
	const added: AddedText = { texts: [], lfs: [], submodules: [] };
	let commit = '';
	let path = '';
	let submodule = false;
	let columns = 0;
	let line = 0;
	let text: string[] = [];
	let lines: number[] = [];
	const endFile = () => {
		if (submodule) added.submodules.push(path);
		else if (LFS_POINTER.test(text[0] ?? '')) added.lfs.push(path);
		if (text.length) added.texts.push({ file: `${path}${nameCommit(commit)}`, path, text: text.join('\n'), lines, commit });
		[path, submodule, columns, text, lines] = ['', false, 0, [], []];
	};
	for (const row of log.split('\n')) {
		const hunk = /^(@@+) .* \+(\d+)(?:,\d+)? \1/.exec(row);
		if (hunk) {
			columns = hunk[1]!.length - 1;
			line = Number(hunk[2]);
		} else if (columns && /^[ +\\-]/.test(row)) {
			const marks = row.slice(0, columns);
			if (marks.includes('-') || marks.startsWith('\\')) continue;
			if (marks.includes('+')) {
				text.push(row.slice(columns));
				lines.push(line);
			}
			line++;
		} else if (row.startsWith(COMMIT)) {
			endFile();
			commit = row.slice(COMMIT.length);
		} else if (row.startsWith('diff ')) endFile();
		else if (row.startsWith('+++ ') || (row.startsWith('--- ') && row !== '--- /dev/null')) {
			// The new name wins; a file that was removed has only the old one. git ends a name that has a blank with a tab.
			const name = row.slice(4).replace(/\t$/, '');
			if (name !== '/dev/null') path = name.replace(/^("?)[ab]\//, '$1');
		} else if (/^(?:index .* |new file mode |deleted file mode )160000$/.test(row)) submodule = true;
	}
	endFile();
	return added;
}

export interface CommitRange {
	/** The commits to scan, with what they stand on. */
	tips: readonly string[];
	/** Commits that the other side has, with what they stand on. */
	not?: readonly string[];
	/** A commit whose lines are named by file only: it stands for edits that are not committed. */
	edits?: string;
	/** The most bytes of patches to read; more throws `TooMuchOutput`. */
	max?: number;
}

export interface ScannedCommits extends AddedText {
	findings: SecretFinding[];
	/** The commits with a finding. */
	found: Set<string>;
}

/**
 * Scans what the commits of a range add. A file that git takes for binary is
 * read as text, so a key among other bytes is found too. Lines that a merge
 * takes from one of its parents are that parent's and scanned there.
 */
export async function scanCommits(git: Git, { tips, not = [], edits, max }: CommitRange, scan: SecretScanner): Promise<ScannedCommits> {
	const range = [...tips, '--not', ...not, '--'];
	const nameCommit = (hash: string) => (hash === edits ? '' : ` in commit ${hash.slice(0, 10)}`);
	const patches = git.run(['log', `--format=${COMMIT}%H`, '-p', '--cc', '--root', '-U0', '--text', '--no-renames', '--no-color', '--no-show-signature', '--no-textconv', '--submodule=short', '--ignore-submodules=none', '--src-prefix=a/', '--dst-prefix=b/', ...range], { max });
	const added = addedText(patches, nameCommit);
	const messages = git
		.run(['log', '-z', '--no-color', '--no-show-signature', '--format=%H%n%B', ...range], { max })
		.split('\0')
		.filter(Boolean)
		.map((entry): CommitText => {
			const commit = entry.slice(0, entry.indexOf('\n'));
			return { file: `the message${nameCommit(commit)}`, text: entry.slice(commit.length + 1), commit };
		});
	const texts = [...added.texts, ...messages];
	const textOf = new Map(texts.map((text) => [text.file, text]));
	const findings = (await scan(texts)).map((finding) => ({ ...finding, ...(textOf.get(finding.file)!.path && { path: textOf.get(finding.file)!.path }) }));
	return { ...added, findings, found: new Set(findings.map(({ file }) => textOf.get(file)!.commit)) };
}
