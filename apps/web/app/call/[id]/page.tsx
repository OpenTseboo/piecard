import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { joinInfo } from '@/app/(app)/calls';
import { phoneAvailable } from '@/app/(app)/phone';
import { CallRoom } from '@/components/call/CallRoom';
import { PhoneIncoming } from '@/components/phone/PhoneIncoming';
import { RealtimeConnection } from '@/components/Realtime';
import { requireUser } from '@/lib/auth';
import { getMyConversations, listMessages, PAGE, readStates } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { ringtone } from '@/lib/schema';
import { withDefaults } from '@/lib/sounds';

const QUICK = ['👍', '❤️', '😂', '✅'];

// Full-screen call outside the app shell. ?video=0 joins with the camera off.
export default async function CallPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ video?: string }> }) {
  const { id } = await params;
  const { video } = await searchParams;
  const { user: me, workspace: ws } = await requireUser();
  const t = await getT();
  const info = await joinInfo(id);
  if (!info) return (
    <main className="call-gone">
      <p>{t('call.ended')}</p>
      <Link className="btn" href="/">{t('call.toChat')}</Link>
    </main>
  );
  const c = (await getMyConversations()).find((x) => x.id === info.conversationId)!;
  const [messages, reads] = await withTenant(ws.id, async (tx) => [await listMessages(tx, c.id, { floor: c.historyFrom }), await readStates(tx, c.id, me)] as const);
  // Phone call waiting („Anklopfen“): this page is often my only open socket, so the phone popup must show here too.
  const tones = (await phoneAvailable()) && await withTenant(ws.id, (tx) => tx.select({ id: ringtone.id, name: ringtone.name }).from(ringtone).where(eq(ringtone.userId, me.id)).orderBy(asc(ringtone.createdAt)));
  return (
    <>
      <RealtimeConnection url={process.env.REALTIME_URL ?? '/rt'} />
      {tones && <PhoneIncoming own={{ sounds: withDefaults(me.sounds), tones }} />}
      <CallRoom info={info} me={{ id: me.id, name: me.name, guest: me.role === 'guest' ? me.company ?? '' : null }} title={c.title} kind={c.kind} video={video !== '0'}
        chat={{ initial: messages, hasMore: messages.length >= PAGE, reads, quick: me.quickReactions?.length ? me.quickReactions : QUICK, receipts: me.readReceipts }} />
    </>
  );
}
