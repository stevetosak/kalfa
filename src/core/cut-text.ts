/**
 * The start of `text` in at most `max` characters, cut at a line end so a
 * link is not split; at a word end when the last line end would keep less
 * than half the room.
 */
export function cutText(text: string, max: number): string {
	if (text.length <= max) return text;
	const head = text.slice(0, max + 1);
	const line = head.lastIndexOf('\n');
	if (line >= max / 2) return text.slice(0, line).trimEnd();
	const word = head.lastIndexOf(' ');
	return (word > 0 ? text.slice(0, word) : text.slice(0, max)).trimEnd();
}
