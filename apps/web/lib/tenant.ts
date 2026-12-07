import { eq } from 'drizzle-orm';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { db } from './db';
import { workspace } from './schema';

// The Host header picks the tenant. Unknown domains get a 404.
// Next forwards the redirect render after a server action to its own origin (localhost:port); x-forwarded-host keeps the real one. Next sets it itself, Traefik too.
const rawHost = (h: Headers) => h.get('x-forwarded-host') ?? h.get('host') ?? '';

export const getHost = async () => rawHost(await headers()).replace(/:\d+$/, '').toLowerCase();

export const findWorkspace = async (host: string) =>
  (await db.select().from(workspace).where(eq(workspace.tenantDomain, host)))[0];

export const getWorkspace = cache(async () => (await findWorkspace(await getHost())) ?? notFound());

export async function origin() {
  const h = await headers();
  const host = rawHost(h);
  const local = /^(localhost|127\.)/.test(host);
  const proto = h.get('x-forwarded-proto') ?? (local ? 'http' : 'https');
  return `${proto}://${host}`;
}
