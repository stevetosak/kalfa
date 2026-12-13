// Puts a build into dist/ (scripts/build.ts), which can be the kalfa that every
// session of the machine runs. The bundle is an entry, `kalfa.mjs`, and chunks
// that it loads, some of them only when a command needs them. So a process can
// ask for a chunk of its own build after the next build went live, and a build
// can stop half-way. Therefore each file appears whole (a rename), a chunk is
// named by its content, the entry comes after its chunks, and the chunks of the
// build before stay.
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const ENTRY = 'kalfa.mjs';
export const CHUNKS = 'chunks';

/** One file of a build, by its path in dist/. */
export interface BuiltFile {
	path: string;
	content: string | Uint8Array;
	/** Whether it is a program that is started by its path. */
	program?: true;
}

/** How long after a build went live a process of the one before may still load a chunk. The longest is a form that waits for the Operator. */
const IN_USE_MS = 60 * 60 * 1000;

/**
 * Writes the files of one build to `dist`, the entry last. The chunks of older
 * builds go, but for those of the build it replaces, and of all that a build in
 * the last hour replaced. A chunk's time is that of the last build that had it.
 */
export function putBuild(dist: string, files: readonly BuiltFile[], now = new Date()): void {
	const before = statSync(join(dist, ENTRY), { throwIfNoEntry: false });
	const ordered = [...files].sort((a, b) => Number(a.path === ENTRY) - Number(b.path === ENTRY));
	for (const { path, content, program } of ordered) {
		const target = join(dist, path);
		const whole = join(dist, `.${path.replaceAll('/', '-')}.${process.pid}`);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(whole, content);
		chmodSync(whole, program ? 0o755 : 0o644);
		utimesSync(whole, now, now);
		renameSync(whole, target);
	}
	if (before && now.getTime() - before.mtimeMs > IN_USE_MS) removeOlderChunks(join(dist, CHUNKS), before.mtimeMs);
}

function removeOlderChunks(dir: string, since: number): void {
	if (!existsSync(dir)) return;
	for (const name of readdirSync(dir)) if (statSync(join(dir, name)).mtimeMs < since) rmSync(join(dir, name));
}
