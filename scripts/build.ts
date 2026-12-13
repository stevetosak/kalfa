// Bundles the CLI into JavaScript that runs on any supported Node, so hooks
// start fast and no machine needs a TypeScript-capable Node. What only some
// commands need (the sync, its secret scanner) is in chunks of its own, which a
// hook does not load.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { adapters } from '../src/adapters/index.ts';
import { build } from 'esbuild';
import { type BuiltFile, CHUNKS, ENTRY, putBuild } from '../src/core/built-files.ts';
import { handledEvents } from '../src/core/fast-path.ts';
import { guardBuild } from '../src/core/live-build.ts';
import { coreModule } from '../src/modules/core.ts';

// dist/ of the folder the machine runs kalfa from is live: only the default branch builds there.
const verdict = guardBuild(process.cwd(), process.env, adapters.values());
if (!verdict.build) {
	console.error(verdict.reason);
	process.exit(1);
}
if (verdict.warning) console.error(verdict.warning);

const DIST = 'dist';

const { outputFiles } = await build({
	entryPoints: { [ENTRY.replace(/\.mjs$/, '')]: 'src/cli/bin.ts' },
	outdir: DIST,
	outExtension: { '.js': '.mjs' },
	chunkNames: `${CHUNKS}/[name]-[hash]`,
	splitting: true,
	write: false,
	bundle: true,
	minify: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	// CommonJS dependencies (yaml) call require() for Node built-ins.
	banner: {
		js: ["#!/usr/bin/env node", "import { createRequire } from 'node:module';", 'const require = createRequire(import.meta.url);'].join('\n'),
	},
});
const bundle = outputFiles.map(({ path, contents }): BuiltFile => {
	const name = relative(DIST, path);
	return { path: name, content: contents, ...(name === ENTRY && { program: true }) };
});

const program = (path: string, content: string): BuiltFile => ({ path, content, program: true });

// The shim knows the Core's events without starting Node.
const shim = program('kalfa-hook', readFileSync('src/cli/kalfa-hook.sh', 'utf8').replace('@CORE_EVENTS@', handledEvents([coreModule]).join(' ')));
const nodeStarter = program('kalfa-node', readFileSync('src/cli/kalfa-node.sh', 'utf8'));

// Each Adapter's shell scripts, as dist/adapters/<harness>/<name>: the shim
// runs context-probe; the harness's status line runs status-tap.
const adapterScripts = [...adapters.keys()].flatMap((name) => {
	const from = join('src/adapters', name);
	return readdirSync(from)
		.filter((file) => file.endsWith('.sh'))
		.map((file) => program(join('adapters', name, file.replace(/\.sh$/, '')), readFileSync(join(from, file), 'utf8')));
});

putBuild(DIST, [...bundle, nodeStarter, ...adapterScripts, shim]);
