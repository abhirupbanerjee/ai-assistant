// Complete type validation before Turbopack allocates its compiler and cache.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const next = require.resolve('next/dist/bin/next');

function run(cli, args, env = process.env) {
  const result = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.signal) {
    console.error(`${args[0]} terminated by ${result.signal}`);
    process.kill(process.pid, result.signal);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(next, ['typegen']);
console.log('Checking application and generated route types...');
run(require.resolve('typescript/bin/tsc'), ['--project', 'tsconfig.build.json', '--diagnostics']);
console.log('Application and route types verified.');
run(next, ['build', ...process.argv.slice(2)], {
  ...process.env,
  POLICYBOT_TYPES_VERIFIED: '1',
});
