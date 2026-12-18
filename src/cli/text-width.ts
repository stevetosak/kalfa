// How wide a text is on a screen, and the two ways to fit it: cut to one line,
// or wrapped at its blanks. Widths count columns, so an emoji or a Han
// character takes two and an accent none.
import { stripVTControlCharacters } from 'node:util';

const PLAIN = /^[\x20-\x7e]*$/;
const WIDE = /\p{Emoji_Presentation}|\ufe0f|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303e\uff01-\uff60]/u;

let segmenter: Intl.Segmenter | undefined;

/** What a reader sees as one character each. */
const charactersOf = (text: string): string[] => (PLAIN.test(text) ? [...text] : [...(segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })).segment(text)].map(({ segment }) => segment));

const columnsOf = (character: string): number => (WIDE.test(character) ? 2 : 1);

export const widthOf = (text: string): number => (PLAIN.test(text) ? text.length : charactersOf(text).reduce((sum, character) => sum + columnsOf(character), 0));

/** `text` with blanks behind it, to `width` columns. */
export const padTo = (text: string, width: number): string => text + ' '.repeat(Math.max(0, width - widthOf(text)));

/** `text` as one line, without what would move the cursor or change the colour of a terminal. */
export const onOneLine = (text: string): string =>
	stripVTControlCharacters(text)
		.replace(/\s+/g, ' ')
		.replace(/\p{Cc}/gu, '')
		.trim();

/** `line` in at most `width` columns; one that was cut ends in `…`. */
export function cutTo(line: string, width: number): string {
	if (widthOf(line) <= width) return line;
	let kept = '';
	let used = 0;
	for (const character of charactersOf(line)) {
		used += columnsOf(character);
		if (used > width - 1) break;
		kept += character;
	}
	return `${kept.trimEnd()}…`;
}

/**
 * Each line of `text` in lines of at most `width` columns, cut at blanks. What
 * goes on from an indented line or a list item stands two columns further in,
 * or `hang` columns from the start. A
 * word that is wider, such as a path, stays whole, so it can be copied.
 */
export function wrapTo(text: string, width: number, hang?: number): string[] {
	return text.split('\n').flatMap((line) => {
		if (widthOf(line) <= width) return [line];
		const lead = /^\s*/.exec(line)![0];
		const indent = ' '.repeat(hang ?? lead.length + (lead || /^(?:[-*]|\d+\.) /.test(line) ? 2 : 0));
		const lines: string[] = [];
		let current = lead;
		let isStart = true;
		for (const word of line.slice(lead.length).split(/(?<=\S) /)) {
			if (!isStart && widthOf(current) + 1 + widthOf(word.trimEnd()) > width) {
				lines.push(current.trimEnd());
				current = indent;
				isStart = true;
			}
			current += isStart ? word : ` ${word}`;
			isStart = false;
		}
		return [...lines, current.trimEnd()];
	});
}
