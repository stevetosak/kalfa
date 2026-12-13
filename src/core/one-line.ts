/** `text` as one line of at most `max` characters: a goal can be a page long, and a list of them shares one hook's cap. */
export function oneLine(text: string, max: number): string {
	const line = text.replace(/\s+/g, ' ').trim();
	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
