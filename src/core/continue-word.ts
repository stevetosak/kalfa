// The continue word: a first prompt after /clear or a Reset that says "go on
// with this session's line of work". Any other first prompt starts a new task.
// A Reset that goes on by itself types the long form, which names the work,
// so the Operator sees in the session what it goes on with.
import { basename } from 'node:path';

export const CONTINUE_WORDS: readonly string[] = ['continue', 'c', 'go on'];

/** The long form: `continue:` and the work it names. */
const NAMED = /^continue:\s*\S/;

/** Case, outer spaces and a closing `.` or `!` do not count. */
export function isContinueWord(prompt: string): boolean {
	const word = prompt.trim().toLowerCase().replace(/[.!]+$/, '').replace(/\s+/g, ' ');
	return CONTINUE_WORDS.includes(word) || NAMED.test(word);
}

/** What the session host types after a Reset that goes on by itself; with no Task, the plain word. */
export const continuePrompt = (task: string, repo: string): string => (task ? `continue: Task ${task} (${basename(repo)})` : CONTINUE_WORDS[0]!);
