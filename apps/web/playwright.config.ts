import { defineConfig } from '@playwright/test';

try { process.loadEnvFile('../../.env'); } catch {}

// Runs against 127.0.0.1, a tenant of its own (the dev tenant is localhost). webServer builds and starts the production servers unless they already run.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  use: { baseURL: process.env.E2E_URL ?? 'http://127.0.0.1:3000', navigationTimeout: 30_000 },
  webServer: { command: 'pnpm --dir ../.. build && pnpm --dir ../.. start', url: 'http://127.0.0.1:3001', reuseExistingServer: true, timeout: 120_000,
    // phone.spec.ts: the app talks to its fake AMI server on E2E_AMI_PORT and writes account files to a temp dir.
    env: { PHONE_ENABLED: '1', REALTIME_INTERNAL_URL: process.env.REALTIME_INTERNAL_URL ?? 'http://127.0.0.1:3001', AMI_HOST: '127.0.0.1', AMI_PORT: process.env.E2E_AMI_PORT ?? '5099', SIP_SECRET: process.env.SIP_SECRET ?? 'e2e-sip-secret', SIP_CONF_DIR: process.env.SIP_CONF_DIR ?? '/tmp/piecard-e2e-sip', SIP_HOOK_SECRET: process.env.SIP_HOOK_SECRET ?? 'e2e-hook-secret' } },
});
