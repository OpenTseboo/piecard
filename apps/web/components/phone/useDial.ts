'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { dialPhone } from '@/app/(app)/phone';
import { openCall } from '@/lib/desktop';
import { useT } from '../I18n';

// Dials and opens /phone/call/<id>. Stores the room token like PhoneIncoming does (the call page cannot fetch it twice).
export function useDial() {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const call = async (raw: string) => {
    if (busy || !raw.trim()) return;
    setBusy(true); setError('');
    try {
      const r = await dialPhone(raw);
      if ('error' in r) return setError(t(`phone.err.${r.error}`));
      localStorage.setItem('pc.phone.' + r.id, JSON.stringify({ url: r.url, token: r.token }));
      openCall(`/phone/call/${r.id}`, (p) => router.push(p));
    } catch { setError(t('phone.err.failed')); } finally { setBusy(false); }
  };
  return { call, busy, error, setError };
}
