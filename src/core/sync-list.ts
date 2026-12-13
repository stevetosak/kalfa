// The sync list (ADR 0004): which projects' memory is in the Shared home, as
// patterns over project keys in the machine settings. A pattern with `!`
// excludes, wherever it stands in the list, so an exclude never depends on the
// order of the lines. Without a list the machine has one home.
import picomatch from 'picomatch';

/** How a pattern reads a key: a repository can start with a dot, a key is lower case, and the list itself handles `!`. */
const MATCH = { dot: true, nocase: true, nonegate: true } as const;

const isExclude = (pattern: string) => pattern.startsWith('!');
const matches = (pattern: string, key: string) => picomatch.isMatch(key, isExclude(pattern) ? pattern.slice(1) : pattern, MATCH);

/** Why a pattern cannot be in the list, or `undefined` when it can. */
function badPattern(pattern: string): string | undefined {
	const glob = isExclude(pattern) ? pattern.slice(1) : pattern;
	if (!glob.trim() || /\s/.test(glob)) return `the pattern '${pattern}' is empty or holds a space`;
	if (glob.startsWith('/') || glob.endsWith('/') || glob.includes('://')) return `the pattern '${pattern}' is no pattern over project keys, such as github.com/<owner>/*`;
	try {
		picomatch.makeRe(glob, MATCH);
	} catch (error) {
		return `the pattern '${pattern}' is not valid: ${(error as Error).message}`;
	}
	return undefined;
}

/** What is wrong with a sync list; empty when it can be used. */
export function syncListProblems(list: readonly string[]): string[] {
	if (!list.some((pattern) => !isExclude(pattern))) return ['a sync list names at least one project to share (** is every project); without sync-list: this machine has one Memory home'];
	return list.map(badPattern).filter((problem) => problem !== undefined);
}

/** The `!` pattern that keeps the project `key` local, whatever else the list says. */
export const excludedBy = (list: readonly string[], key: string): string | undefined => list.find((pattern) => isExclude(pattern) && matches(pattern, key));

/** Whether the list shares the project `key`. */
export const listShares = (list: readonly string[], key: string): boolean => !excludedBy(list, key) && list.some((pattern) => !isExclude(pattern) && matches(pattern, key));
