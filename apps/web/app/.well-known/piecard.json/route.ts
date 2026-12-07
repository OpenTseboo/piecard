import { findWorkspace, getHost } from '@/lib/tenant';

// Desktop and mobile apps detect the server here ("Server gefunden: Studio Nord").
export async function GET() {
  const ws = await findWorkspace(await getHost());
  if (!ws) return Response.json({ error: 'unknown tenant' }, { status: 404 });
  return Response.json(
    { name: ws.name, logo: null, version: process.env.npm_package_version ?? '0.1.0', login: ['password', 'magic_link'] },
    { headers: { 'access-control-allow-origin': '*' } },
  );
}
