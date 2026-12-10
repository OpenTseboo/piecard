// Asterisk asks here for every incoming provider call; the answer is "ring" or "busy" (internal, SIP_HOOK_SECRET).
import { hookAuthorized, incoming } from '@/lib/phone-calls';
import { maskNumbers } from '@/lib/phone';

export async function POST(req: Request) {
  if (!hookAuthorized(req)) return new Response(null, { status: 401 });
  const f = await req.formData();
  const [account, from, chan] = ['account', 'from', 'chan'].map((k) => String(f.get(k) ?? ''));
  if (!account || !chan) return new Response('busy');
  return new Response(await incoming({ account, from, chan }).catch((e) => {
    // only the message, numbers masked: a DB error can echo the caller's number in its parameters
    console.error(`phone: incoming failed (${maskNumbers(chan)}), answering busy:`, maskNumbers(String((e as Error)?.message ?? e)));
    return 'busy' as const;
  }));
}
