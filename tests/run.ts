import { buildRelease } from '../build.ts';
import { runArchitectureTests } from './architecture.ts';
import { runCompatTests } from './compat.ts';
import { runCoreTests } from './core.ts';
import { runHostTests } from './hosts.ts';

async function main(): Promise<void> {
  await buildRelease();
  await runArchitectureTests();
  await runCompatTests();
  await runCoreTests();
  await runHostTests();
  console.log('\nAll template gates and host tests passed.');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
