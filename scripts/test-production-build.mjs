// Run with node --test scripts/test-production-build.mjs after npm run build.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

test('production type checking covers app and generated route types', () => {
  const project = ts.getParsedCommandLineOfConfigFile(resolve('tsconfig.build.json'), {}, ts.sys);
  assert.deepEqual(project.errors, []);
  const roots = new Set(project.fileNames.map(file => relative(process.cwd(), file).split(sep).join('/')));
  for (const file of ['next-env.d.ts', 'src/app/layout.tsx', 'src/lib/db/db-types.ts',
    '.next/types/validator.ts', '.next/types/routes.d.ts']) {
    assert.ok(roots.has(file), `Missing production type root: ${file}`);
  }
  for (const file of roots) {
    assert.doesNotMatch(file, /^(scripts|eval|services|test-portal|\.next\/dev)\/|\.(test|spec)\.tsx?$/);
  }
});

test('standalone files include the schema and renderer fallbacks', () => {
  for (const file of ['src/lib/provider-registry.ts', 'scripts/build.mjs', 'docker-compose.yml']) {
    assert.equal(existsSync(resolve('.next/standalone', file)), false, `Unexpected standalone file: ${file}`);
  }
  for (const file of [
    'src/lib/db/schema.sql',
    'node_modules/chart.js/dist/chart.umd.min.js',
    'node_modules/chartjs-plugin-datalabels/dist/chartjs-plugin-datalabels.min.js',
    'node_modules/mermaid/dist/mermaid.min.js',
  ]) {
    const copy = readFileSync(resolve('.next/standalone', file));
    assert.ok(copy.equals(readFileSync(file)), `Standalone copy differs: ${file}`);
  }
});
