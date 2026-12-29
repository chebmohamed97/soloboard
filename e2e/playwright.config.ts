import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import { partsOf, runners } from './helpers/env';

export default defineConfig({
  testDir: 'tests',
  // Not *.spec.ts: `bun test` would run those as unit tests.
  testMatch: '**/*.e2e.ts',
  globalSetup: './helpers/global-setup.ts',
  workers: runners,
  fullyParallel: true,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  // Started one after another, so the build of the first is there for the others.
  webServer: Array.from({ length: runners }, (_, runner) => ({
    command: `bun scripts/dev.ts ${runner ? 'preview' : 'build'} ${runner}`,
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    url: partsOf(runner).appUrl,
    reuseExistingServer: false,
  })),
});
