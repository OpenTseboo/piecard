// Asterisk asks here for every incoming provider call; the answer is "ring" or "busy" (internal, SIP_HOOK_SECRET).
import { hookAuthorized, incoming } from '@/lib/phone-calls';

export async function POST(req: Request) {
  if (!hookAuthorized(req)) return new Response(null, { status: 401 });
  const f = await req.formData();
  const [account, from, chan] = ['account', 'from', 'chan'].map((k) => String(f.get(k) ?? ''));
  if (!account || !chan) return new Response('busy');
  return new Response(await incoming({ account, from, chan }).catch(() => 'busy' as const));
}
