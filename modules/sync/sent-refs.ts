// What this machine sends of itself beside the branch: the commit of its own ref
// and one for the code of each checkout. They are made in a small repository of
// the sync, which keeps a ref for each with the commit that the remote took last.
// So a send knows what the remote has, and what was replaced goes with the next
// clean-up, while in the home every code bundle would stay for weeks.
import { existsSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { stringify } from 'yaml';
import { formatText } from '../../src/core/memory/home-format.ts';
import { manifestText } from './code-bundle.ts';
import { type Git, gitIn } from './git-run.ts';
import { homeGit } from './home-git.ts';
import type { SentCheckout } from './look.ts';
import { BUNDLES, CODE, CODE_FILE, FORMAT_FILE, HELD_FILE, MACHINES, machineText, type MachineState, MANIFEST_FILE, type OtherMachine, readMachine, STATE_FILE } from './machines.ts';
import { sentDir } from './sync-folder.ts';

/** The refs of one machine with the commit of each. */
export type Refs = ReadonlyMap<string, string>;

/** Where the code of the checkout `id` of the machine `name` is. */
export const codeRef = (name: string, id: string): string => `${CODE}${name}/${id}`;

interface TreeEntry {
	path: string;
	/** A blob, or a tree. */
	object: string;
	isTree?: boolean;
}

export class SentRefs {
	readonly dir: string;
	private readonly name: string;
	private readonly git: Git;

	/** `name`: the name of this machine, under which its refs are on the remote. */
	constructor(home: string, name: string) {
		this.dir = sentDir(home);
		this.name = name;
		if (!existsSync(this.dir)) {
			const made = `${this.dir}.new`;
			rmSync(made, { recursive: true, force: true });
			gitIn(dirname(made)).run(['init', '--quiet', '--bare', '--template=', made]);
			renameSync(made, this.dir);
		}
		this.git = homeGit(this.dir);
	}

	get machineRef(): string {
		return `${MACHINES}${this.name}`;
	}

	/** What the remote took last under this name. What was sent under an earlier one is not known any more. */
	sent(): Refs {
		const refs = this.git.run(['for-each-ref', '--format=%(objectname) %(refname)']).split('\n').filter(Boolean).map((line) => line.split(' ') as [string, string]);
		return new Map(refs.filter(([, ref]) => ref === this.machineRef || ref.startsWith(`${CODE}${this.name}/`)).map(([commit, ref]) => [ref, commit]));
	}

	/** What this machine says of itself in one of the commits. */
	read(commit: string): OtherMachine {
		return readMachine(this.git, this.name, commit, '');
	}

	/** The bytes of the code in commits of codeCommits. */
	sizeOf(commits: readonly string[]): number {
		const asked = commits.map((commit) => `${commit}:${CODE_FILE}\n`).join('');
		return this.git.run(['cat-file', '--batch-check=%(objectsize)'], { input: asked }).split('\n').reduce((sum, size) => sum + Number(size), 0);
	}

	private blob(text: string): string {
		return this.git.run(['hash-object', '-w', '--stdin'], { input: text }).trim();
	}

	private tree(entries: readonly TreeEntry[]): string {
		return this.git.run(['mktree'], { input: entries.map(({ path, object, isTree }) => `${isTree ? '040000 tree' : '100644 blob'} ${object}\t${path}\n`).join('') }).trim();
	}

	/** The folder with what the others get of each checkout beside its code; none when there is nothing. */
	bundlesTree(checkouts: readonly SentCheckout[]): string | undefined {
		const folders = checkouts.map(({ id, manifest, held }): TreeEntry => {
			const file = manifest ? { path: MANIFEST_FILE, object: this.blob(manifestText(manifest)) } : { path: HELD_FILE, object: this.blob(stringify(held)) };
			return { path: id, object: this.tree([file]), isTree: true };
		});
		return folders.length ? this.tree(folders) : undefined;
	}

	/** The same folder of a commit that was sent. */
	bundlesOf(commit: string): string | undefined {
		return /^040000 tree (\w+)\t/.exec(this.git.run(['ls-tree', commit, BUNDLES]))?.[1];
	}

	/** A commit without a parent that holds the state and the folder, in the number of this kalfa's home format. */
	stateCommit(state: MachineState, bundles: string | undefined): string {
		const files = [
			{ path: FORMAT_FILE, object: this.blob(formatText) },
			{ path: STATE_FILE, object: this.blob(machineText(state)) },
		];
		return this.git.run(['commit-tree', '-m', state.machine, this.tree([...files, ...(bundles ? [{ path: BUNDLES, object: bundles, isTree: true }] : [])])]).trim();
	}

	/** The ref of each checkout's code with its commit, whose time is that of the bundle, so the same code gives the same commit. */
	codeCommits(checkouts: readonly SentCheckout[]): Map<string, string> {
		return new Map(
			checkouts.flatMap(({ id, manifest, code }) => {
				if (!manifest || !code) return [];
				const tree = this.tree([{ path: CODE_FILE, object: this.git.run(['hash-object', '-w', '--no-filters', code]).trim() }]);
				const dated = this.git.with({ GIT_AUTHOR_DATE: manifest.made, GIT_COMMITTER_DATE: manifest.made });
				return [[codeRef(this.name, id), dated.run(['commit-tree', '-m', id, tree]).trim()] as const];
			}),
		);
	}

	/** Notes what the remote has now. */
	note(refs: Refs): void {
		const gone = this.git.run(['for-each-ref', '--format=%(refname)']).split('\n').filter((ref) => ref && !refs.has(ref));
		const input = [...gone.map((ref) => `delete ${ref}\n`), ...[...refs].map(([ref, commit]) => `update ${ref} ${commit}\n`)].join('');
		this.git.run(['update-ref', '--stdin'], { input });
	}

	/** Lets go of what the remote does not have, at the end of a send: a commit for the next push is under no ref before it. */
	clean(): void {
		this.git.run(['prune', '--expire=now']);
	}
}
