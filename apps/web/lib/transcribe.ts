import { readFile } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { getMessage } from './chat';
import { withTenant } from './db';
import { filePath } from './files';
import { publish } from './redis';
import { attachment, participant } from './schema';

// ponytail: in-process via after(); lib/cleanup.ts restarts transcripts lost on a restart. Job queue if that matters.
// Whisper ASR webservice (onerahmet/openai-whisper-asr-webservice); language auto-detected.
export async function runTranscript(workspaceId: string, id: string) {
  const [a] = await withTenant(workspaceId, (tx) => tx.select().from(attachment).where(eq(attachment.id, id)));
  if (!a) return;
  let text = '';
  try {
    const form = new FormData();
    form.append('audio_file', new Blob([await readFile(filePath(a.storageKey))], { type: a.mime }), a.name);
    const r = await fetch(`${process.env.TRANSCRIBE_URL}/asr?task=transcribe&output=txt&encode=true`, {
      method: 'POST', body: form, signal: AbortSignal.timeout(30 * 60_000),
    });
    if (r.ok) text = (await r.text()).trim();
    else console.error('transcribe', r.status, await r.text());
  } catch (e) {
    console.error('transcribe', e);
  }
  // Same statement stores and reads messageId: if the message was sent meanwhile, push the update; otherwise sendMessage picks it up.
  const out = await withTenant(workspaceId, async (tx) => {
    const [row] = await tx.update(attachment).set({ transcript: text }).where(eq(attachment.id, id))
      .returning({ messageId: attachment.messageId, conversationId: attachment.conversationId });
    if (!row?.messageId) return null;
    const message = await getMessage(tx, row.messageId);
    const users = await tx.select({ id: participant.userId }).from(participant).where(eq(participant.conversationId, row.conversationId));
    return message && { message, users: users.map((u) => u.id) };
  });
  if (out) await publish(workspaceId, out.users, { type: 'message', message: out.message });
}
