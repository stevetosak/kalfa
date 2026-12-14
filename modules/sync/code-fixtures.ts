// Two machines that share a home, each with a clone of one origin: the Shared
// project's code beside its memory, and a project that stays Local, for the
// tests of the code that goes from one machine to the other.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tempDir } from '../../test/helpers.ts';
import { commit, git } from './bundle-fixtures.ts';
import { noteTurn } from './checkout-store.ts';
import { type MachineSend, type MachineSent, sendMachine } from './machine-ref.ts';
import { CODE, CODE_FILE } from './machines.ts';
import { type Machine, refusedRead, twoMachines } from './sync-fixtures.ts';

export interface Place extends Machine {
	/** Its clone of the Shared project's origin, on main. */
	app: string;
	/** A turn ended in this checkout (its clone when not given), and what waits goes out. */
	turn(checkout?: string, options?: Partial<MachineSend>): Promise<MachineSent>;
	/** A worktree of the clone on a new branch from origin's main. */
	worktree(branch: string): string;
}

const URL = 'git@github.com:o/app.git';

/**
 * A clone of the bare repository `origin` whose URL is the one of a real host, so
 * the project has the same key in each checkout; an ssh of its own answers for
 * the host.
 */
export function cloneAs(origin: string, url: string, dir: string): string {
	mkdirSync(dirname(dir), { recursive: true });
	const ssh = `${origin}.ssh`;
	writeFileSync(ssh, `#!/bin/sh\nfor command; do :; done\ncase "$command" in\n\tgit-upload-pack*) exec git upload-pack '${origin}' ;;\n\tgit-receive-pack*) exec git receive-pack '${origin}' ;;\nesac\n`);
	chmodSync(ssh, 0o755);
	git(dirname(dir), '-c', `core.sshCommand=${ssh}`, 'clone', '-q', url, dir);
	git(dir, 'config', 'core.sshCommand', ssh);
	return dir;
}

/** A bare repository with one commit on main. */
export function originWith(root: string, name: string, files: Record<string, string>): string {
	const [seed, origin] = [join(root, `${name}-seed`), join(root, `${name}.git`)];
	mkdirSync(seed);
	git(seed, 'init', '-q', '-b', 'main');
	commit(seed, files, 'the base');
	git(root, 'clone', '-q', '--bare', seed, origin);
	return origin;
}

export async function twoPlaces(files: Record<string, string> = {}) {
	const world = await twoMachines();
	const origin = originWith(world.root, 'app', { '.gitignore': 'ignored/\n*.env\n', 'a.txt': 'one\ntwo\nthree\n', 'b.txt': 'b\n', ...files });
	const place = (machine: Machine): Place => {
		const app = cloneAs(origin, URL, join(machine.env.HOME!, 'work', 'app'));
		return {
			...machine,
			app,
			async turn(checkout = app, options = {}) {
				noteTurn(machine.home, checkout);
				return sendMachine(machine.env, { hostOf: () => undefined, ask: refusedRead, ...options });
			},
			worktree(branch) {
				const path = join(dirname(app), 'app.worktrees', branch.replace('/', '-'));
				git(app, 'worktree', 'add', '-q', '--no-track', '-b', branch, path, 'origin/main');
				return path;
			},
		};
	};
	return { ...world, origin, one: place(world.one), two: place(world.two), place: (name: string) => place(world.joins(name)) };
}

/** Every object of the remote `bare` as text, with its refs; the objects inside its Code bundles too, which stand on those of the project's `origin`. */
export function everyObject(bare: string, origin: string): string {
	const textOf = (dir: string): string[] =>
		git(dir, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)')
			.split('\n')
			.filter(Boolean)
			.map((line) => `${line}\n${git(dir, 'cat-file', '-p', line.split(' ')[0]!)}`);
	const inside = tempDir();
	git(inside, 'init', '-q', '--bare');
	writeFileSync(join(inside, 'objects/info/alternates'), `${origin}/objects\n`);
	const refs = git(bare, 'for-each-ref', '--format=%(refname)', CODE).split('\n').filter(Boolean);
	for (const ref of refs) {
		const file = join(inside, 'code.bundle');
		writeFileSync(file, execFileSync('git', ['-C', bare, 'cat-file', 'blob', `${ref}:${CODE_FILE}`]));
		git(inside, 'bundle', 'unbundle', file);
	}
	return [git(bare, 'for-each-ref'), ...textOf(bare), ...textOf(inside)].join('\n');
}
