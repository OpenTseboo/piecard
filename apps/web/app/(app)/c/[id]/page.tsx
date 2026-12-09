import { and, asc, desc, eq, gt, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CallBanner, CallButtons } from '@/components/call/CallBanner';
import { Conversation } from '@/components/Conversation';
import { PersonButton, PersonStatus } from '@/components/Person';
import { PresenceDot } from '@/components/Realtime';
import { CopyButton, InviteButton } from '@/components/InviteDialog';
import { Thread } from '@/components/Thread';
import { Avatar, Icon } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { getMyConversations, listMessages, PAGE, readStates } from '@/lib/chat';
import { withTenant } from '@/lib/db';
import { getLocale, getT } from '@/lib/i18n-server';
import { linkName, linkUrl } from '@/lib/guests';
import { canAddMembers, canEditRoom, canInviteGuests, canStartCall } from '@/lib/permissions';
import { conversation, inviteLink, user } from '@/lib/schema';
import { origin } from '@/lib/tenant';
import { addMembers, setGuestsAllowed } from '../../actions';
import { revokeInvite } from '../../guests';

const QUICK = ['👍', '❤️', '😂', '✅'];
const num = (v?: string) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

// ?m=<id> jumps to a message (search, links), ?thread=<root> opens the thread panel instead of Details.
export default async function ConversationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ m?: string; thread?: string; details?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const thread = num(sp.thread), focus = num(sp.m);
  const { user: me, workspace: ws } = await requireUser();
  const c = (await getMyConversations()).find((x) => x.id === id);
  if (!c) notFound(); // also for rooms the user is not in: no hint that they exist
  const t = await getT();
  const m = { wsRole: me.role, roomRole: c.myRole };
  const quick = me.quickReactions?.length ? me.quickReactions : QUICK;
  const isRoom = c.kind === 'group' || c.kind === 'guest_room';
  const canInvite = canInviteGuests(c.kind, m);
  const guests = c.members.filter((x) => x.guest != null).length;
  const me2 = { id: me.id, name: me.name, guest: me.role === 'guest' ? me.company ?? '' : null };
  const other = c.kind === 'dm' ? c.members.find((x) => x.id !== me.id) : undefined;
  const [messages, threadItems, reads, addable, links, [info]] = await withTenant(ws.id, async (tx) => [
    await listMessages(tx, id, { floor: c.historyFrom, ...(focus && focus !== thread ? { from: focus } : {}) }),
    thread ? await listMessages(tx, id, { thread, floor: c.historyFrom }) : [],
    await readStates(tx, id, me),
    canAddMembers(c.kind, m)
      ? await tx.select({ id: user.id, name: user.name }).from(user)
        .where(and(eq(user.status, 'active'), ne(user.role, 'guest'), notInArray(user.id, c.members.map((x) => x.id)))).orderBy(asc(user.name))
      : [],
    canInvite
      ? await tx.select().from(inviteLink).where(and(eq(inviteLink.conversationId, id), isNull(inviteLink.revokedAt),
        or(isNull(inviteLink.expiresAt), gt(inviteLink.expiresAt, new Date())))).orderBy(desc(inviteLink.createdAt))
      : [],
    // For the intro and the DM header: when the conversation started, who started it, when the other person was last here.
    await tx.select({ createdAt: conversation.createdAt, creator: user.name,
      otherActive: other ? sql<string | null>`(select last_active_at from "user" where id = ${other.id})` : sql<null>`null`,
      otherStatus: other && me.role !== 'guest' // guests see no presence, so no status either
        ? sql<string | null>`(select status_text from "user" where id = ${other.id} and (status_until is null or status_until > now()))` : sql<null>`null` })
      .from(conversation).leftJoin(user, eq(user.id, conversation.createdBy)).where(eq(conversation.id, id)),
  ] as const);
  const locale = await getLocale();
  const since = info.createdAt.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
  const otherActive = info.otherActive ? new Date(info.otherActive).toISOString() : null;
  const intro = (
    <div className="conv-intro">
      {other ? <>
        <PersonButton id={other.id} name={other.name} decorative><Avatar id={other.id} name={other.name} size={64} /></PersonButton>
        <h2><PersonButton id={other.id} name={other.name} className="person-name-btn">{other.name}</PersonButton></h2>
        <p className="muted">{t('intro.dm', { name: other.name })}</p>
      </> : <>
        <div className="conv-intro-icon">{c.kind === 'group_dm'
          ? <span className="avatars">{c.members.filter((x) => x.id !== me.id).slice(0, 3).map((x) => <Avatar key={x.id} id={x.id} name={x.name} size={44} />)}</span>
          : <Icon name={c.kind === 'guest_room' ? 'users' : 'lock'} size={26} />}</div>
        <h2>{c.title}</h2>
        <p className="muted">{info.creator ? t('intro.room', { name: info.creator, date: since }) : t('intro.roomNoCreator', { date: since })}</p>
        {c.description && <p>{c.description}</p>}
      </>}
    </div>
  );
  const base = await origin();
  const people = c.members.map((x) => ({ id: x.id, name: x.name }));

  return (
    <>
      <main className="main">
        <header className="main-head">
          <Link href="/" className="icon-btn mobile-only" aria-label={t('common.back')}><Icon name="back" size={20} /></Link>
          <div className="grow head-title">
            <div className="row" style={{ gap: 8 }}>
              <h1>{other ? <PersonButton id={other.id} name={other.name} className="person-name-btn">{c.title}</PersonButton> : c.title}</h1>
              {c.kind === 'guest_room' && <span className="guest-badge hide-narrow">{t('conv.guests', { n: guests })}</span>}
              {isRoom && <span className="row muted hide-narrow" style={{ gap: 4, fontSize: 12 }}><Icon name="lock" size={13} />{t('conv.inviteOnly')}</span>}
            </div>
            <div className="muted ellipsis" style={{ fontSize: 13 }}>{other
              ? <>{other.guest != null && `${other.guest ? t('guest.badge', { company: other.guest }) : t('draw.guest')} · `}<PersonStatus id={other.id} lastActiveAt={otherActive} />{info.otherStatus && <> · <span className="dm-status">{info.otherStatus}</span></>}</>
              : [c.description, t('conv.members', { n: c.members.length })].filter(Boolean).join(' · ')}</div>
          </div>
          <Link href={`/c/${id}?details=1`} scroll={false} className="icon-btn narrow-only" aria-label={t('details.title')}><Icon name="users" /></Link>
          {canInvite && <InviteButton conversationId={id} room={c.title} />}
          {canStartCall(m) && <CallButtons conversationId={id} ringable={isRoom} />}
          <div className="avatars hide-narrow">
            {c.members.slice(0, 3).map((x) => <Avatar key={x.id} id={x.id} name={x.name} size={28} />)}
            {c.members.length > 3 && <span className="avatar" style={{ width: 28, height: 28, background: 'var(--neutral)', color: 'var(--text-2)', fontSize: 11 }}>+{c.members.length - 3}</span>}
          </div>
        </header>
        <CallBanner conversationId={id} initial={c.call} me={me.id} />
        <Conversation key={id} id={id} me={me2} quick={quick} title={c.title} guests={c.kind === 'guest_room'}
          initial={messages} hasMore={messages.length >= PAGE} reads={reads} receipts={me.readReceipts}
          focus={focus && messages.some((x) => x.id === focus) ? focus : undefined} members={people} intro={intro} />
      </main>

      {thread && threadItems.length > 0 ? (
        <Thread key={thread} conversationId={id} root={thread} me={me2} quick={quick} initial={threadItems}
          guests={c.kind === 'guest_room'} focus={focus} members={people} />
      ) : <aside className="details" data-open={sp.details ? '' : undefined} aria-label={t('details.label')}>
        <div className="row">
          <h2 className="grow">{t('details.title')}</h2>
          <Link href={`/c/${id}`} scroll={false} className="icon-btn narrow-only" aria-label={t('details.close')}><Icon name="x" /></Link>
        </div>
        <div className="card">
          <div className="row" style={{ gap: 8, fontWeight: 600, fontSize: 13 }}><span style={{ color: 'var(--accent-text)', display: 'flex' }}><Icon name="shield" /></span>{t(isRoom ? 'details.private' : 'details.privateDm')}</div>
          <div className="muted" style={{ fontSize: 13 }}>{t(isRoom ? 'details.privateText' : 'details.privateDmText')}</div>
        </div>
        <div className="stack" style={{ gap: 10 }}>
          <div className="section-label" style={{ padding: 0 }}>{t('details.team', { n: c.members.length })}</div>
          {c.members.map((x) => (
            <PersonButton key={x.id} id={x.id} name={x.name} className="row member-row">
              <span style={{ display: 'flex' }}><Avatar id={x.id} name={x.name} size={28}>{x.id !== me.id && <PresenceDot id={x.id} />}</Avatar></span>
              <span className="grow">{x.id === me.id ? t('common.youCap') : x.name}</span>
              {x.guest != null && <span className="guest-badge">{x.guest ? t('guest.badge', { company: x.guest }) : t('draw.guest')}</span>}
              {isRoom && x.role === 'admin' && <span className="faint" style={{ fontSize: 12 }}>{t('common.admin')}</span>}
            </PersonButton>
          ))}
        </div>
        {links.length > 0 && (
          <div className="stack links-list">
            <div className="section-label" style={{ padding: 0 }}>{t('glink.links')}</div>
            {links.map((l) => (
              <div key={l.id} className="card">
                <b className="ellipsis">{linkName(l, t)}</b>
                <span className="faint" style={{ fontSize: 12 }}>
                  {l.maxUses ? t('glink.used', { n: l.uses, max: l.maxUses }) : t('glink.usedUnlimited', { n: l.uses })}
                  {' · '}{l.expiresAt ? t('glink.expires', { date: l.expiresAt.toLocaleDateString() }) : t('glink.never')}
                </span>
                <div className="row" style={{ gap: 6 }}>
                  <CopyButton text={linkUrl(base, l.id, c.title)} />
                  <form action={revokeInvite.bind(null, l.id)}><button className="btn small" style={{ color: 'var(--danger)' }}>{t('glink.revoke')}</button></form>
                </div>
              </div>
            ))}
          </div>
        )}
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
      </aside>}
    </>
  );
}
