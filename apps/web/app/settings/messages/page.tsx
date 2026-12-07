import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { user, workspace } from '@/lib/schema';

async function save(form: FormData) {
  'use server';
  const { user: me, workspace: ws } = await requireUser();
  // Grapheme split keeps flags and skin tones together; anything that isn't a pictograph is dropped.
  const seg = new Intl.Segmenter();
  const quick = [...seg.segment(String(form.get('quick') ?? ''))].map((s) => s.segment).filter((s) => /\p{Extended_Pictographic}/u.test(s)).slice(0, 5);
  await withTenant(ws.id, async (tx) => {
    await tx.update(user).set({ quickReactions: quick.length ? quick : null, readReceipts: form.get('receipts') === 'on' }).where(eq(user.id, me.id));
    if (me.role === 'admin') await tx.update(workspace).set({ transcripts: form.get('transcripts') === 'on' }).where(eq(workspace.id, ws.id));
  });
  redirect('/settings/messages?saved=1');
}

export default async function Messages({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const { user: me, workspace: ws } = await requireUser();
  const [t, { saved }] = [await getT(), await searchParams];
  return (
    <main className="page" style={{ maxWidth: 560 }}>
      <h1>{t('settings.messages')}</h1>
      {saved && <div className="notice" role="status">{t('appearance.saved')}</div>}
      <form className="stack" action={save}>
        <label className="field">{t('messages.quick')}
          <input name="quick" defaultValue={(me.quickReactions ?? ['👍', '❤️', '😂', '✅']).join(' ')} style={{ fontSize: 18 }} aria-describedby="quick-hint" />
          <span id="quick-hint" className="faint" style={{ fontWeight: 400 }}>{t('messages.quickHint')}</span>
        </label>
        <div className="stack" style={{ gap: 4 }}>
          <label className="check"><input type="checkbox" name="receipts" defaultChecked={me.readReceipts} aria-describedby="receipts-hint" />{t('messages.receipts')}</label>
          <span id="receipts-hint" className="faint" style={{ fontSize: 12, paddingLeft: 28 }}>{t('messages.receiptsHint')}</span>
        </div>
        {me.role === 'admin' && <label className="check"><input type="checkbox" name="transcripts" defaultChecked={ws.transcripts} />{t('messages.transcripts')}</label>}
        <button className="btn primary" style={{ alignSelf: 'flex-start' }}>{t('common.save')}</button>
      </form>
    </main>
  );
}
