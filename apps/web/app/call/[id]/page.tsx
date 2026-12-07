import Link from 'next/link';
import { joinInfo } from '@/app/(app)/calls';
import { CallRoom } from '@/components/call/CallRoom';
import { RealtimeConnection } from '@/components/Realtime';
import { requireUser } from '@/lib/auth';
import { getMyConversations, listMessages, PAGE, readStates } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';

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
  return (
    <>
      <RealtimeConnection url={process.env.REALTIME_URL ?? '/rt'} />
      <CallRoom info={info} me={{ id: me.id, name: me.name, guest: me.role === 'guest' ? me.company ?? '' : null }} title={c.title} kind={c.kind} video={video !== '0'}
        chat={{ initial: messages, hasMore: messages.length >= PAGE, reads, quick: me.quickReactions?.length ? me.quickReactions : QUICK, receipts: me.readReceipts }} />
    </>
  );
}
