import { defineConfig } from '@playwright/test';

try { process.loadEnvFile('../../.env'); } catch {}

// Runs against 127.0.0.1, a tenant of its own (the dev tenant is localhost). webServer builds and starts the production servers unless they already run.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  use: { baseURL: process.env.E2E_URL ?? 'http://127.0.0.1:3000', navigationTimeout: 30_000 },
  webServer: { command: 'pnpm --dir ../.. build && pnpm --dir ../.. start', url: 'http://127.0.0.1:3001', reuseExistingServer: true, timeout: 120_000 },
});
