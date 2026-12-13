// A Code bundle (ADR 0004): the unfinished code of one checkout, as a folder of
// two files. `code.bundle` is a git bundle with the commits that origin does
// not have and one commit more for the edits; `bundle.yaml` says what that is
// and what is not in it, so a machine can list the bundles of another one
// without opening them. make-bundle.ts writes the folder, apply-bundle.ts puts
// its code on a worktree.
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { z } from 'zod';
import { isProjectKey } from '../../src/core/memory/home.ts';
import { readVersioned, type VersionedFormat } from '../../src/core/versioned-file.ts';

/** The refs in the git bundle; the branch's real name is in the manifest. */
export const HEAD_REF = 'refs/kalfa/head';
export const EDITS_REF = 'refs/kalfa/edits';

const commit = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'a full commit hash');

const manifestSchema = z.strictObject({
	schema: z.literal(1),
	/** The repository, by its project key. */
	project: z.string().refine(isProjectKey, 'a project key'),
	// It becomes an argument of git: never one that reads as an option.
	branch: z.string().regex(/^[^-\s\p{Cc}][^\s\p{Cc}]*$/u, 'a branch name'),
	/** The branch's last commit. */
	head: commit,
	'head-at': z.iso.datetime(),
	/** How many commits of the branch origin did not have. */
	commits: z.int().min(0),
	/** The commits the bundle stands on: origin had them, and the other machine needs them first. None when origin had nothing of the branch. */
	base: z.array(commit),
	/** A commit on `head` with the edits that were not committed; absent when there were none. */
	edits: commit.optional(),
	/** The Task the checkout works on. */
	task: z.string().min(1).optional(),
	made: z.iso.datetime(),
	/** The first names of the untracked files, which stay where they are, and how many more there are. */
	untracked: z.strictObject({ names: z.array(z.string()), more: z.int().min(0) }),
	/**
	 * Files that changed and whose content is not in the bundle: too large, or
	 * kept elsewhere by git itself (git-lfs, a submodule), for which a commit in
	 * the bundle has only the pointer.
	 */
	'left-out': z.array(z.strictObject({ path: z.string(), why: z.enum(['large', 'lfs', 'submodule']) })),
});

export type CodeBundle = z.infer<typeof manifestSchema>;
export type LeftOut = CodeBundle['left-out'][number];
export type Untracked = CodeBundle['untracked'];

export const codeBundleFormat: VersionedFormat<CodeBundle> = { name: 'Code bundle', current: 1, schema: manifestSchema };

export const manifestPath = (dir: string): string => join(dir, 'bundle.yaml');
export const gitBundlePath = (dir: string): string => join(dir, 'code.bundle');

/** What the Code bundle in `dir` holds; `undefined` when there is none. */
export const readCodeBundle = (dir: string): CodeBundle | undefined => readVersioned(manifestPath(dir), codeBundleFormat);

/** Puts a bundle into `dir` in place of the one there. The manifest goes first and comes last, so a half one is none. */
export function writeCodeBundle(dir: string, bundle: CodeBundle, writeGitBundle: (path: string) => void): void {
	rmSync(manifestPath(dir), { force: true });
	writeGitBundle(gitBundlePath(dir));
	writeFileSync(manifestPath(dir), stringify(bundle));
}
