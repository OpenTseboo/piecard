import { and, asc, eq, notInArray } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { Conversation } from '@/components/Conversation';
import { Avatar, Icon } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { getMyConversations, listMessages, PAGE } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { canAddMembers, canEditRoom } from '@/lib/permissions';
import { user } from '@/lib/schema';
import { addMembers, setGuestsAllowed } from '../../actions';

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user: me, workspace: ws } = await requireUser();
  const c = (await getMyConversations()).find((x) => x.id === id);
  if (!c) notFound(); // also for rooms the user is not in: no hint that they exist
  const t = await getT();
  const m = { wsRole: me.role, roomRole: c.myRole };
  const isRoom = c.kind === 'group' || c.kind === 'guest_room';
  const [messages, addable] = await withTenant(ws.id, async (tx) => [
    await listMessages(tx, id),
    canAddMembers(c.kind, m)
      ? await tx.select({ id: user.id, name: user.name }).from(user)
        .where(and(eq(user.status, 'active'), notInArray(user.id, c.members.map((x) => x.id)))).orderBy(asc(user.name))
      : [],
  ] as const);

  return (
    <>
      <main className="main">
        <header className="main-head">
          <div className="grow" style={{ minWidth: 220 }}>
            <div className="row" style={{ gap: 8 }}>
              <h1>{c.title}</h1>
              {/* ponytail: guests arrive with M4, until then the count is 0 */}
              {c.kind === 'guest_room' && <span className="guest-badge">{t('conv.guests', { n: 0 })}</span>}
              {isRoom && <span className="row muted" style={{ gap: 4, fontSize: 12 }}><Icon name="lock" size={13} />{t('conv.inviteOnly')}</span>}
            </div>
            <div className="muted" style={{ fontSize: 13 }}>{[c.description, t('conv.members', { n: c.members.length })].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="avatars">
            {c.members.slice(0, 3).map((x) => <Avatar key={x.id} id={x.id} name={x.name} size={28} />)}
            {c.members.length > 3 && <span className="avatar" style={{ width: 28, height: 28, background: 'var(--neutral)', color: 'var(--text-2)', fontSize: 11 }}>+{c.members.length - 3}</span>}
          </div>
        </header>
        <Conversation key={id} id={id} me={{ id: me.id, name: me.name }} title={c.title} guests={c.kind === 'guest_room'} initial={messages} hasMore={messages.length >= PAGE} />
      </main>

      <aside className="details" aria-label={t('details.label')}>
        <h2>{t('details.title')}</h2>
        <div className="card">
          <div className="row" style={{ gap: 8, fontWeight: 600, fontSize: 13 }}><span style={{ color: 'var(--accent-text)', display: 'flex' }}><Icon name="shield" /></span>{t(isRoom ? 'details.private' : 'details.privateDm')}</div>
          <div className="muted" style={{ fontSize: 13 }}>{t(isRoom ? 'details.privateText' : 'details.privateDmText')}</div>
        </div>
        <div className="stack" style={{ gap: 10 }}>
          <div className="section-label" style={{ padding: 0 }}>{t('details.team', { n: c.members.length })}</div>
          {c.members.map((x) => (
            <div key={x.id} className="row">
              <span style={{ display: 'flex' }}><Avatar id={x.id} name={x.name} size={28} /></span>
              <span className="grow">{x.id === me.id ? t('common.youCap') : x.name}</span>
              {isRoom && x.role === 'admin' && <span className="faint" style={{ fontSize: 12 }}>{t('common.admin')}</span>}
            </div>
          ))}
        </div>
        {addable.length > 0 && (
          <form className="stack" style={{ gap: 8 }} action={addMembers.bind(null, id)}>
            <div className="section-label" style={{ padding: 0 }}>{t('details.add')}</div>
            <div className="pick">
              {addable.map((p) => <label key={p.id} className="check"><input type="checkbox" name="members" value={p.id} />{p.name}</label>)}
            </div>
            <button className="btn small" style={{ alignSelf: 'flex-start' }}>{t('details.addSubmit')}</button>
          </form>
        )}
        {canEditRoom(c.kind, m) && (
          <form className="stack" style={{ gap: 6 }} action={setGuestsAllowed.bind(null, id)}>
            <label className="check"><input type="checkbox" name="allowed" defaultChecked={c.kind === 'guest_room'} />{t('details.allowGuests')}</label>
            <span className="faint" style={{ fontSize: 12 }}>{t('details.allowGuestsHint')}</span>
            <button className="btn small" style={{ alignSelf: 'flex-start' }}>{t('common.save')}</button>
          </form>
        )}
      </aside>
    </>
  );
}
