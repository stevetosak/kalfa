// `kalfa setup link` / `unlink`: run kalfa from this checkout. Link puts symlinks to
// the checkout's built `kalfa` and `kalfa-hook` into the user's bin folder, so
// a change is live after `npm run build`; unlink removes only those links.
// `kalfa setup doctor` shows which mode is on.
import { existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { KalfaError } from '../../core/errors.ts';
import { samePath } from '../../core/same-path.ts';
import { type Command, parseCommandArgs } from '../command.ts';
import { printText, say } from '../output.ts';

export const LINKED = { kalfa: 'kalfa.mjs', 'kalfa-hook': 'kalfa-hook' } as const;

export function binDir(env: NodeJS.ProcessEnv): string {
	if (env.KALFA_BIN_DIR) return env.KALFA_BIN_DIR;
	if (!env.HOME) throw new KalfaError('HOME is not set; name the bin folder with KALFA_BIN_DIR');
	return join(env.HOME, '.local', 'bin');
}

/** Where the symlink at `path` points, absolute; `undefined` when it is not a symlink. */
export function linkTarget(path: string): string | undefined {
	try {
		if (!lstatSync(path).isSymbolicLink()) return undefined;
	} catch {
		return undefined;
	}
	return resolve(join(path, '..'), readlinkSync(path));
}

const isOnPath = (dir: string, env: NodeJS.ProcessEnv): boolean => (env.PATH ?? '').split(delimiter).some((entry) => entry !== '' && samePath(entry, dir));

export function linkCommand(packageRoot: () => string): Command {
	return {
		name: 'link',
		audience: 'person',
		summary: 'Run kalfa from this checkout, by links on the PATH',
		old: [{ name: 'link' }],
		usage: '',
		about: 'The links go to ~/.local/bin, or to the folder that KALFA_BIN_DIR names.',
		async run(args, io) {
			parseCommandArgs(args, {});
			const dist = join(packageRoot(), 'dist');
			const bin = binDir(io.env);
			const plan = Object.entries(LINKED).map(([name, file]) => ({ path: join(bin, name), target: join(dist, file) }));
			for (const { path, target } of plan) {
				if (!existsSync(target)) throw new KalfaError(`${target} does not exist; run npm run build in ${packageRoot()}`);
				const current = linkTarget(path);
				if (current === undefined && existsSync(path)) throw new KalfaError(`${path} exists and is not a link; remove it first`);
				if (current !== undefined && !samePath(current, target)) throw new KalfaError(`${path} links to ${current}; run kalfa setup unlink from that checkout first`);
			}
			mkdirSync(bin, { recursive: true });
			for (const { path, target } of plan) {
				if (linkTarget(path) !== undefined) continue;
				symlinkSync(target, path);
				say(io, `link ${path} → ${target}`);
			}
			say(io, `kalfa runs from ${packageRoot()}`);
			if (!isOnPath(bin, io.env)) {
				say(io, `${bin} is not on PATH, so a shell does not find kalfa. Add this line to your shell's login profile (~/.zprofile for zsh, the shell of macOS) and open a new shell:`);
				printText(io, `  export PATH="${bin}:$PATH"`);
			}
			return 0;
		},
	};
}

export function unlinkCommand(packageRoot: () => string): Command {
	return {
		name: 'unlink',
		audience: 'person',
		summary: 'Take the links to this checkout away',
		usage: '',
		old: [{ name: 'unlink' }],
		async run(args, io) {
			parseCommandArgs(args, {});
			const dist = join(packageRoot(), 'dist');
			let removed = 0;
			for (const [name, file] of Object.entries(LINKED)) {
				const path = join(binDir(io.env), name);
				const current = linkTarget(path);
				if (current === undefined) continue;
				if (!samePath(current, join(dist, file))) {
					io.err(`kalfa: ${path} links to ${current}, not to this checkout; left in place`);
					continue;
				}
				rmSync(path);
				removed++;
				say(io, `remove ${path}`);
			}
			if (!removed) say(io, 'no links to this checkout');
			return 0;
		},
	};
}
