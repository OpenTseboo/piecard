'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { useT } from './I18n';
import { toast } from './Toast';
import { Avatar } from './ui';

// Profile picture: crops the chosen image to a centred square and scales it to 256 px in the browser (no image library
// on the server), then uploads it. router.refresh() reloads the CSS rule from AvatarStyles.
export function AvatarEdit({ id, name, has }: { id: string; name: string; has: boolean }) {
  const t = useT();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function send(method: 'POST' | 'DELETE', body?: Blob) {
    setBusy(true);
    const r = await fetch('/api/avatar', { method, body, headers: body ? { 'Content-Type': body.type } : undefined }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return toast(t(r?.status === 415 ? 'profile.photoType' : 'common.saveFailed'), true);
    toast(t(method === 'POST' ? 'profile.photoSaved' : 'profile.photoRemoved'));
    router.refresh();
  }

  async function pick(f: File | undefined) {
    if (!f) return;
    const img = await createImageBitmap(f).catch(() => null);
    if (!img) return toast(t('profile.photoType'), true);
    const side = Math.min(img.width, img.height), c = document.createElement('canvas');
    c.width = c.height = 256;
    c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/webp', 0.85));
    // Safari has no WebP encoder and falls back to PNG: fine, the server takes both.
    if (blob) await send('POST', blob);
  }

  return (
    <div className="avatar-edit">
      <Avatar id={id} name={name} size={64} />
      <div className="row" style={{ gap: 6 }}>
        <button type="button" className="btn small" disabled={busy} onClick={() => input.current?.click()}>{t(has ? 'profile.photoChange' : 'profile.photoAdd')}</button>
        {has && <button type="button" className="btn small" disabled={busy} onClick={() => send('DELETE')}>{t('profile.photoRemove')}</button>}
      </div>
      <input ref={input} type="file" accept="image/*" hidden aria-label={t('profile.photo')}
        onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
    </div>
  );
}
