// SIP accounts: sealed passwords in the DB, plain text only in the Asterisk account files (SIP_CONF_DIR, shared
// volume, included by Asterisk's pjsip.conf), reload via AMI. Plus the LiveKit SIP trunks between LiveKit and Asterisk.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CreateSipOutboundTrunkOptions } from 'livekit-server-sdk';
import { SipClient } from 'livekit-server-sdk';
import { ami } from './ami.ts';
import { sipAccount } from './schema.ts';

export type Account = typeof sipAccount.$inferSelect;

const key = () => {
  if (!process.env.SIP_SECRET) throw new Error('SIP_SECRET missing');
  return createHash('sha256').update(process.env.SIP_SECRET).digest();
};

// AES-256-GCM, "v1.<iv>.<tag>.<data>" in base64url.
export function sealPassword(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

export function openPassword(sealed: string): string {
  const [v, iv, tag, data] = sealed.split('.');
  if (v !== 'v1' || data === undefined) throw new Error('bad sealed password');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

// Values come from the user: a line break would inject config sections into the file, and an unescaped ; starts a comment.
const clean = (v: string) => {
  if (/[\x00-\x1f\x7f]/.test(v)) throw new Error('invalid SIP setting');
  return v.replaceAll(';', '\\;');
};

type ConfAccount = Pick<Account, 'id' | 'workspaceId' | 'userId' | 'server' | 'domain' | 'username' | 'displayName' | 'number' | 'transport'>;

// Endpoint name = account id. SIP 5060 is not published: inbound INVITEs come only through the registration's NAT
// entry, so a short expiration and qualify keep it open. send_pai + trust_id_outbound carry CLIR (CALLERID(pres)) out. The dialplan (context from-provider) reads PC_ACCOUNT and hands it to web.
export function accountConf(a: ConfAccount, password: string): string {
  const [id, server, user] = [clean(a.id), clean(a.server), clean(a.username)];
  const domain = a.domain ? clean(a.domain) : server;
  const uri = `sip:${server}${a.transport === 'udp' ? '' : `\\;transport=${a.transport}`}`; // the ; must be escaped, else it starts a comment
  const transport = `transport-${a.transport}`;
  return `[${id}]
type=endpoint
context=from-provider
disallow=all
allow=g722,alaw,ulaw
outbound_auth=${id}-auth
aors=${id}
from_user=${user}
from_domain=${domain}
callerid="${clean(a.displayName).replaceAll('"', '')}" <${clean(a.number)}>
transport=${transport}
${a.transport === 'tls' ? 'media_encryption=sdes\n' : ''}rtp_symmetric=yes
force_rport=yes
rewrite_contact=yes
direct_media=no
send_pai=yes
trust_id_outbound=yes
set_var=PC_ACCOUNT=${id}
set_var=PC_WORKSPACE=${clean(a.workspaceId)}
set_var=PC_USER=${clean(a.userId)}

[${id}-auth]
type=auth
auth_type=userpass
username=${user}
password=${clean(password)}

[${id}]
type=aor
contact=${uri}
qualify_frequency=30

[${id}-reg]
type=registration
transport=${transport}
outbound_auth=${id}-auth
server_uri=${uri}
client_uri=sip:${user}@${domain}
contact_user=${id}
line=yes
endpoint=${id}
retry_interval=60
expiration=120
`;
}

const confDir = () => process.env.SIP_CONF_DIR ?? '/data/sip';
// Reload, not Command: Command needs the AMI right "command" (any CLI command), Reload only "system".
const reload = (call: typeof ami) => call({ Action: 'Reload', Module: 'res_pjsip.so' });
const write = (a: Account) => writeFile(join(confDir(), `${a.id}.conf`), accountConf(a, openPassword(a.password)), { mode: 0o600 });

// All accounts of all tenants: runs as DB owner (RLS would hide other workspaces), only at startup and on account changes.
async function ownerAccounts(id?: string): Promise<Account[]> {
  const [{ default: postgres }, { drizzle }, { eq }] = await Promise.all([import('postgres'), import('drizzle-orm/postgres-js'), import('drizzle-orm')]);
  const sql = postgres(process.env.DATABASE_OWNER_URL!, { max: 1 });
  try {
    const q = drizzle(sql, { casing: 'snake_case' }).select().from(sipAccount);
    return await (id ? q.where(eq(sipAccount.id, id)) : q);
  } finally {
    await sql.end();
  }
}

export async function writeAccount(id: string): Promise<void> {
  const [a] = await ownerAccounts(id);
  if (!a) return removeAccount(id);
  await mkdir(confDir(), { recursive: true, mode: 0o700 });
  await write(a);
  await reload(ami);
}

export async function removeAccount(id: string): Promise<void> {
  await unlink(join(confDir(), `${id}.conf`)).catch((e) => { if (e.code !== 'ENOENT') throw e; });
  await reload(ami);
}

// Rewrites every account file from the DB and removes the rest, so the volume can be thrown away.
export async function syncAll(deps: { accounts(): Promise<Account[]>; ami: typeof ami } = { accounts: () => ownerAccounts(), ami }): Promise<void> {
  const dir = confDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const accounts = await deps.accounts();
  for (const a of accounts) await write(a);
  const keep = new Set(accounts.map((a) => `${a.id}.conf`));
  for (const f of await readdir(dir)) if (f.endsWith('.conf') && !keep.has(f)) await unlink(join(dir, f));
  await reload(deps.ami);
}

export async function registrationState(id: string): Promise<'registered' | 'rejected' | 'unregistered'> {
  const reg = (await ami({ Action: 'PJSIPShowRegistrationsOutbound' })).find((m) => m.ObjectName === `${id}-reg`);
  const s = reg?.Status?.toLowerCase();
  return s === 'registered' || s === 'rejected' ? s : 'unregistered';
}

// LiveKit side, idempotent by name: Asterisk → LiveKit lands in the room named by the callee (<workspaceId>.<phoneCallId>),
// LiveKit → Asterisk goes out over piecard-out.
export async function ensureTrunks(): Promise<void> {
  const sip = new SipClient(process.env.LIVEKIT_URL!, process.env.LIVEKIT_API_KEY!, process.env.LIVEKIT_API_SECRET!);
  let inbound = (await sip.listSipInboundTrunk()).find((t) => t.name === 'piecard-asterisk');
  if (!inbound) {
    // ponytail: the /16 around Asterisk's address covers the Docker network; a fixed subnet in compose would allow just that.
    const { address } = await lookup(process.env.AMI_HOST ?? 'asterisk', { family: 4 });
    const net = address.split('.').slice(0, 2).join('.') + '.0.0/16';
    inbound = await sip.createSipInboundTrunk('piecard-asterisk', [], { allowedAddresses: [net] });
  }
  if (!(await sip.listSipDispatchRule()).some((r) => r.name === 'piecard-callee')) {
    await sip.createSipDispatchRule({ type: 'callee', roomPrefix: '', randomize: false }, { name: 'piecard-callee', trunkIds: [inbound.sipTrunkId] });
  }
  if (!(await sip.listSipOutboundTrunk()).some((t) => t.name === 'piecard-out')) {
    await sip.createSipOutboundTrunk('piecard-out', 'asterisk:5060', ['*'], { // LiveKit refuses an empty number list
      transport: 2 as CreateSipOutboundTrunkOptions['transport'], // SIP_TRANSPORT_TCP (@livekit/protocol is not a direct dependency)
      authUsername: 'livekit', authPassword: process.env.LIVEKIT_SIP_PASSWORD,
    });
  }
}
