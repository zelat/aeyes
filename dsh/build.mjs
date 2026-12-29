import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const absWorkingDir = fileURLToPath(new URL('.', import.meta.url));
const { name } = JSON.parse(await readFile(new URL('package.json', import.meta.url), 'utf8'));

await build({
  absWorkingDir,
  entryPoints: ['src/index.ts'],
  outfile: 'lib/index.js',
  platform: 'node',
  format: 'esm',
  packages: 'external',
  target: 'node24',
  bundle: true,
});

await build({
  absWorkingDir,
  entryPoints: ['src/client.tsx'],
  outfile: 'lib/client.js',
  platform: 'browser',
  format: 'cjs',
  jsx: 'automatic',
  target: 'es2022',
  external: ['react', 'react-dom'],
  loader: { '.svg': 'dataurl', '.css': 'text' },
  define: { 'process.env.NODE_ENV': '"production"' },
  bundle: true,
  minify: true,
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory(require){const module={exports:{}};` },
  footer: { js: 'return module.exports;}});' },
});
