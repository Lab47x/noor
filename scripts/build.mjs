// Builds everything the desktop app runs:
//   dist/            the React app (Vite)
//   dist-server/     the backend as one ES module, plus PGlite's WebAssembly files next to it
//   dist-electron/   the Electron main process
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { build as vite } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function buildServer(outdir = path.join(root, 'dist-server')) {
  fs.mkdirSync(outdir, { recursive: true });
  await esbuild({
    entryPoints: [path.join(root, 'src/server/main.ts')],
    outfile: path.join(outdir, 'server.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: true,
    logLevel: 'warning',
    // Bundled CommonJS code may call require(); give the ES module one.
    banner: { js: "import { createRequire as __noorRequire } from 'node:module'; const require = __noorRequire(import.meta.url);" },
  });
  // PGlite loads these relative to its own module, which is now server.mjs.
  const pglite = path.join(root, 'node_modules/@electric-sql/pglite/dist');
  for (const f of ['pglite.wasm', 'pglite.data', 'initdb.wasm']) fs.copyFileSync(path.join(pglite, f), path.join(outdir, f));
}

export async function buildElectron() {
  // The preload runs sandboxed, so it must be one CommonJS file too.
  await esbuild({
    entryPoints: [path.join(root, 'electron/preload.ts')],
    outfile: path.join(root, 'dist-electron/preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    logLevel: 'warning',
  });
  await esbuild({
    entryPoints: [path.join(root, 'electron/main.ts')],
    outfile: path.join(root, 'dist-electron/main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: true,
    logLevel: 'warning',
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const d of ['dist', 'dist-server', 'dist-electron']) fs.rmSync(path.join(root, d), { recursive: true, force: true });
  await vite({ root, logLevel: 'warn' });
  await buildServer();
  await buildElectron();
  console.log('built dist/, dist-server/ and dist-electron/');
}
