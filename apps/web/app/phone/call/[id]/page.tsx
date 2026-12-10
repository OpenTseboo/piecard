import Link from 'next/link';
import { and, asc, eq } from 'drizzle-orm';
import { phoneAvailable } from '@/app/(app)/phone';
import { PhoneCall } from '@/components/phone/PhoneCall';
import { PhoneIncoming } from '@/components/phone/PhoneIncoming';
import { RealtimeConnection } from '@/components/Realtime';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { phoneCall, phoneContact, ringtone } from '@/lib/schema';
import { withDefaults } from '@/lib/sounds';

// A running phone call of mine, outside the app shell like /call/<id> (the desktop app opens it in its call window).
// The room token comes from answerPhone/dialPhone via localStorage (see PhoneCall).
export default async function PhoneCallPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user: me, workspace: ws } = await requireUser();
  const t = await getT();
  const row = (await phoneAvailable()) && /^[0-9a-f-]{36}$/.test(id)
    ? (await withTenant(ws.id, (tx) => tx.select({ call: phoneCall, name: phoneContact.name, company: phoneContact.company })
      .from(phoneCall).leftJoin(phoneContact, eq(phoneContact.id, phoneCall.contactId)).where(and(eq(phoneCall.id, id), eq(phoneCall.userId, me.id)))))[0]
    : undefined;
  if (!row || (row.call.status !== 'ringing' && row.call.status !== 'answered')) return (
    <main className="call-gone">
      <p>{t('call.ended')}</p>
      <Link className="btn" href="/">{t('call.toChat')}</Link>
    </main>
  );
  const { call } = row;
  const tones = await withTenant(ws.id, (tx) => tx.select({ id: ringtone.id, name: ringtone.name }).from(ringtone).where(eq(ringtone.userId, me.id)).orderBy(asc(ringtone.createdAt)));
  return <>
    <RealtimeConnection url={process.env.REALTIME_URL ?? '/rt'} />
    <PhoneIncoming own={{ sounds: withDefaults(me.sounds), tones }} />
    <PhoneCall id={id} remote={call.remote} name={row.name} company={row.company} outgoing={call.direction === 'out'} answeredAt={call.answeredAt?.toISOString() ?? null} />
  </>;
}
