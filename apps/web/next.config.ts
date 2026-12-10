import type { NextConfig } from 'next';

try { process.loadEnvFile('../../.env'); } catch {}

// allowedDevOrigins: the E2E tenant runs on 127.0.0.1 (dev tenant: localhost).
// serverActions: the vCard import posts a file of up to 2 MB.
export default { allowedDevOrigins: ['127.0.0.1'], experimental: { serverActions: { bodySizeLimit: '3mb' } } } satisfies NextConfig;
