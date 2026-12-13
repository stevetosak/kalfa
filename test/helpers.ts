import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Io } from '../src/cli/io.ts';
import { type Layer, memoryHome, writeRecords } from '../src/core/memory/home.ts';
import type { RecordStatus, RecordType } from '../src/core/memory/record.ts';
import { programsOnPath } from '../src/core/path-lookup.ts';

/** By its real path, as git and `process.cwd()` give it: the temp folder of macOS is behind a symbolic link. */
export function tempDir(): string {
	return realpathSync(mkdtempSync(join(tmpdir(), 'kalfa-test-')));
}

/** A directory that looks like a repository root (a `.git` folder), with the given files. */
export function tempRepo(files: Record<string, string> = {}): string {
	const root = tempDir();
	mkdirSync(join(root, '.git'));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(join(root, path, '..'), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
}

/** A PATH with only these programs, such as the one of a harness that an app started: no Node, no jq. Each runs the real program from this PATH. */
export function pathOf(...programs: string[]): string {
	const dir = tempDir();
	for (const program of programs) {
		const [real] = programsOnPath(process.env, program);
		if (!real) throw new Error(`${program} is not on PATH`);
		writeFileSync(join(dir, program), `#!/bin/sh\nexec "${real}" "$@"\n`);
		chmodSync(join(dir, program), 0o755);
	}
	return dir;
}

/** A real git repository (for `git check-ignore`), with the given files. */
export function gitRepo(files: Record<string, string> = {}): string {
	const root = tempRepo(files);
	execFileSync('git', ['init', '-q', '--', root]);
	return root;
}

export interface CapturedIo extends Io {
	stdout: string[];
	stderr: string[];
}

export function captureIo(cwd: string, env: NodeJS.ProcessEnv = { HOME: tempDir() }, stdin = ''): CapturedIo {
	const stdout: string[] = [];
	const stderr: string[] = [];
	return { cwd, env, stdout, stderr, stdin: async () => stdin, out: (text) => stdout.push(text), err: (text) => stderr.push(text) };
}

/**
 * A record written straight into the Memory home and committed, without the
 * memory Module's `kalfa memory add`: the Core's own tests need records, not
 * the Module.
 */
export function seedRecord(env: NodeJS.ProcessEnv, layer: Layer, id: string, header: { type: RecordType; summary: string; status?: RecordStatus }, message = `seed ${header.type} ${id} (${layer.label})`): void {
	const record = { id, header: { schema: 1 as const, status: 'active' as const, created: '2026-11-01', confirmed: '2026-11-01', ...header }, body: '' };
	writeRecords(memoryHome(env), [{ layer, record }], message);
}

/**
 * A record as an older kalfa wrote it (a rule record, or a proposed one): no
 * write command makes one now (ADR 0003), but the migration still reads them.
 */
export function legacyRecord(env: NodeJS.ProcessEnv, layer: Layer, id: string, header: { type: RecordType; summary: string; status?: RecordStatus }): void {
	seedRecord(env, layer, id, header, `legacy ${header.type} ${id} (${layer.label})`);
}
