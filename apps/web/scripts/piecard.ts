// piecard tenant create --domain <domain> --admin <email> [--name <workspace name>] [--admin-name <name>]
// Runs as DB owner (cross-tenant), prints the admin's invitation link (7 days).
import { createHash, randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import postgres from 'postgres';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { domain: { type: 'string' }, admin: { type: 'string' }, name: { type: 'string' }, 'admin-name': { type: 'string' } },
});

if (positionals.join(' ') !== 'tenant create' || !values.domain || !values.admin?.includes('@')) {
  console.error('Usage: piecard tenant create --domain <domain> --admin <email> [--name <name>] [--admin-name <name>]');
  process.exit(1);
}

const domain = values.domain.toLowerCase();
const email = values.admin.toLowerCase();
const name = values.name ?? domain.split('.')[0].replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const slug = domain.replace(/[^a-z0-9]+/g, '-');
const token = randomBytes(32).toString('base64url');

const sql = postgres(process.env.DATABASE_OWNER_URL!);
try {
  await sql.begin(async (tx) => {
    const [ws] = await tx`insert into workspace (name, slug, tenant_domain) values (${name}, ${slug}, ${domain}) returning id`;
    const [u] = await tx`insert into "user" (workspace_id, email, name, role) values (${ws.id}, ${email}, ${values['admin-name'] ?? email.split('@')[0]}, 'admin') returning id`;
    await tx`insert into auth_token (workspace_id, user_id, kind, token_hash, expires_at)
             values (${ws.id}, ${u.id}, 'invite', ${createHash('sha256').update(token).digest('hex')}, now() + interval '7 days')`;
  });
  const proto = /^(localhost|127\.)/.test(domain) ? 'http' : 'https';
  const port = /^(localhost|127\.)/.test(domain) ? ':3000' : '';
  // APP_BASE_URL (installer) wins when it names this domain, e.g. http://host:8080
  const env = process.env.APP_BASE_URL?.replace(/\/$/, '');
  const base = env && new URL(env).hostname === domain ? env : `${proto}://${domain}${port}`;
  console.log(`Tenant "${name}" created for ${domain}.\nAdmin invitation (valid 7 days):\n${base}/auth/invite/${token}`);
} catch (e) {
  console.error((e as { code?: string }).code === '23505' ? `Domain ${domain} is already in use.` : e);
  process.exitCode = 1;
} finally {
  await sql.end();
}
