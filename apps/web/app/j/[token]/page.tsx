import { redirect } from 'next/navigation';
import { eq, inArray } from 'drizzle-orm';
import { Logo } from '@/components/ui';
import { getSession, sessionAccount } from '@/lib/auth';
import { isParticipant } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { canJoinNow, runningCall } from '@/lib/guests';
import { getT } from '@/lib/i18n-server';
import { linkUsable, parseLinkPath, tokenHash } from '@/lib/invites';
import { clientIp, rateLimited } from '@/lib/redis';
import { conversation, inviteLink, user } from '@/lib/schema';
import { getWorkspace } from '@/lib/tenant';
import { GuestJoin } from './GuestJoin';

// The guest's way in: /j/<room-slug>-<token>. An unusable link never reveals the room.
export default async function JoinPage({ params }: { params: Promise<{ token: string }> }) {
  const raw = (await params).token;
  const [ws, t] = [await getWorkspace(), await getT()];
  const token = parseLinkPath(raw);
  const limited = await rateLimited(`link:${await clientIp()}`, 30, 60);
  const data = token && !limited ? await withTenant(ws.id, async (tx) => {
    const [link] = await tx.select().from(inviteLink).where(eq(inviteLink.tokenHash, tokenHash(token)));
    const running = link && await runningCall(tx, link);
    if (!link || !linkUsable(link, !!running)) return null;
    const ids = [link.createdBy ?? '', ...(running?.participants ?? [])];
    const names = new Map((await tx.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids))).map((u) => [u.id, u.name]));
    const [room] = await tx.select({ name: conversation.name }).from(conversation).where(eq(conversation.id, link.conversationId));
    const s = await getSession();
    const member = s && await isParticipant(tx, link.conversationId, s.user.id);
    return {
      link, running, member, inviter: names.get(link.createdBy ?? '') ?? '?', room: room?.name ?? '?',
      present: (running?.participants ?? []).map((id) => ({ id, name: names.get(id) ?? '?' })),
    };
  }) : null;
  if (data?.member) redirect(data.running ? `/call/${data.running.id}` : `/c/${data.link.conversationId}`);

  if (!data) return (
    <main className="auth">
      <div className="auth-card stack">
        <div><Logo size={40} /><h1>{limited ? t('error.rate') : t('join.invalid')}</h1></div>
        {!limited && <div className="muted">{t('join.invalidHint')}</div>}
      </div>
    </main>
  );
  const a = await sessionAccount();
  const waiting = a?.user.role === 'guest' && a.user.inviteLinkId === data.link.id && a.user.status === 'invited';
  return (
    <GuestJoin token={token!} waiting={waiting} canJoin={canJoinNow(data.link, !!data.running)} inviter={data.inviter} workspace={ws.name} room={data.room}
      present={data.present} scope={data.link.scope} waitingRoom={data.link.waitingRoom} passcode={!!data.link.passcodeHash} />
  );
}
