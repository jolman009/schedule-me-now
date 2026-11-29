// Compile the server (and the shared @shift/core package) into one JavaScript file,
// so production starts with plain `node` instead of compiling TypeScript at every cold start.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
// npm packages stay as normal imports from node_modules (Prisma and pdfkit load their own
// files at runtime). Only our own TypeScript, including @shift/core, is bundled.
const external = Object.keys(pkg.dependencies).filter((name) => name !== '@shift/core');

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external,
  logLevel: 'info',
});
