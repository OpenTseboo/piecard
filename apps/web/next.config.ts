import type { NextConfig } from 'next';

try { process.loadEnvFile('../../.env'); } catch {}

// allowedDevOrigins: the E2E tenant runs on 127.0.0.1 (dev tenant: localhost).
export default { allowedDevOrigins: ['127.0.0.1'] } satisfies NextConfig;
