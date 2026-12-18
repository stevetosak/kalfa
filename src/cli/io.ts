// What a command reads from and writes to, so tests run commands in process.
import { text } from 'node:stream/consumers';

/** What a stream writes to: how many columns a line has, and whether colour shows. */
export interface Screen {
	width: number;
	colour: boolean;
}

export interface Io {
	cwd: string;
	env: NodeJS.ProcessEnv;
	stdin(): Promise<string>;
	out(text: string): void;
	err(text: string): void;
	/** What stdout writes to; a pipe when not given. */
	screen?: Screen;
}

/** A pipe, a file or an agent's shell. */
export const PIPE: Screen = { width: 160, colour: false };

/** A terminal that does not say how wide it is, and the least that a line gets. */
const USUAL_WIDTH = 80;
const LEAST_WIDTH = 40;

/** The screen of a stream: its terminal, or a pipe. */
export function screenOf({ isTTY, columns }: { isTTY?: boolean; columns?: number }, env: NodeJS.ProcessEnv): Screen {
	if (!isTTY) return PIPE;
	return { width: Math.max(LEAST_WIDTH, columns || USUAL_WIDTH), colour: !env.NO_COLOR && env.TERM !== 'dumb' };
}

export const processIo: Io = {
	cwd: process.cwd(),
	env: process.env,
	// An interactive terminal gives no input instead of waiting for it.
	stdin: async () => (process.stdin.isTTY ? '' : text(process.stdin)),
	out: (text) => process.stdout.write(`${text}\n`),
	err: (text) => process.stderr.write(`${text}\n`),
	screen: screenOf(process.stdout, process.env),
};
