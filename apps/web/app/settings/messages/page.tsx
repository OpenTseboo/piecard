import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { AutoForm } from '@/components/AutoForm';
import { Group, Row, SetPage, Switch } from '@/components/SettingsUi';
import { requireAdmin, requireUser } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { getT } from '@/lib/i18n-server';
import { user, workspace } from '@/lib/schema';

async function save(form: FormData) {
  'use server';
  const { user: me, workspace: ws } = await requireUser();
  // Grapheme split keeps flags and skin tones together; anything that isn't a pictograph is dropped.
  const seg = new Intl.Segmenter();
  const quick = [...seg.segment(String(form.get('quick') ?? ''))].map((s) => s.segment).filter((s) => /\p{Extended_Pictographic}/u.test(s)).slice(0, 5);
  await withTenant(ws.id, (tx) => tx.update(user).set({ quickReactions: quick.length ? quick : null, readReceipts: form.get('receipts') === 'on' }).where(eq(user.id, me.id)));
  revalidatePath('/', 'layout');
}

async function saveWorkspace(form: FormData) {
  'use server';
  const { workspace: ws } = await requireAdmin();
  await withTenant(ws.id, (tx) => tx.update(workspace).set({ transcripts: form.get('transcripts') === 'on' }).where(eq(workspace.id, ws.id)));
}

export default async function Messages() {
  const { user: me, workspace: ws } = await requireUser();
  const t = await getT();
  return (
    <SetPage title={t('settings.messages')} intro={t('messages.intro')}>
      <AutoForm action={save}>
        <Group>
          <Row label={t('messages.quick')} hint={t('messages.quickHint')} htmlFor="quick">
            <input id="quick" name="quick" defaultValue={(me.quickReactions ?? ['👍', '❤️', '😂', '✅']).join(' ')} style={{ fontSize: 18, width: 200 }} />
          </Row>
          <Row label={t('messages.receipts')} hint={t('messages.receiptsHint')} htmlFor="receipts">
            <Switch id="receipts" name="receipts" defaultChecked={me.readReceipts} />
          </Row>
        </Group>
      </AutoForm>
      {me.role === 'admin' && (
        <AutoForm action={saveWorkspace}>
          <Group title={t('settings.workspaceAdmin')}>
            <Row label={t('messages.transcripts')} hint={t('messages.transcriptsHint')} htmlFor="transcripts">
              <Switch id="transcripts" name="transcripts" defaultChecked={ws.transcripts} />
            </Row>
          </Group>
        </AutoForm>
      )}
    </SetPage>
  );
}
