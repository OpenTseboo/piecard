// Asterisk hangup hook: the channel is over (internal, SIP_HOOK_SECRET).
import { ended, hookAuthorized } from '@/lib/phone-calls';

export async function POST(req: Request) {
  if (!hookAuthorized(req)) return new Response(null, { status: 401 });
  const f = await req.formData();
  const chan = String(f.get('chan') ?? '');
  if (chan) await ended(chan, Number(f.get('cause') ?? 0));
  return new Response(null, { status: 204 });
}
