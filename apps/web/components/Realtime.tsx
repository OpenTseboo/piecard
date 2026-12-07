'use client';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { realtimeToken } from '@/app/(app)/actions';
import type { RtEvent } from '@/lib/redis';

// One socket per tab. Components subscribe with useRealtime(). "open" fires on every (re)connect
// so lists can fetch what they missed while offline.
export type ClientEvent = RtEvent | { type: 'open' };
const listeners = new Set<(e: ClientEvent) => void>();
const emit = (e: ClientEvent) => listeners.forEach((l) => l(e));

let online = true;
const onlineSubs = new Set<() => void>();
const setOnline = (v: boolean) => { online = v; onlineSubs.forEach((f) => f()); };
export const useOnline = () => useSyncExternalStore((f) => (onlineSubs.add(f), () => onlineSubs.delete(f)), () => online, () => true);

export function useRealtime(fn: (e: ClientEvent) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l = (e: ClientEvent) => ref.current(e);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
}

// A path ("/rt", "/lk") means: same host as the page, behind the HTTPS proxy.
export function socketUrl(base: string) {
  if (!base.startsWith('/')) return base;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${base}`;
}

export function RealtimeConnection({ url }: { url: string }) {
  useEffect(() => {
    let ws: WebSocket | null = null;
    let stopped = false, retry = 0, timer: ReturnType<typeof setTimeout>;
    const schedule = () => { if (!stopped) timer = setTimeout(connect, Math.min(30_000, 500 * 2 ** retry++)); };
    async function connect() {
      let token: string;
      try { token = await realtimeToken(); } catch { setOnline(false); return schedule(); }
      ws = new WebSocket(`${socketUrl(url)}?token=${encodeURIComponent(token)}`);
      ws.onopen = () => { retry = 0; setOnline(true); emit({ type: 'open' }); };
      ws.onmessage = (m) => emit(JSON.parse(m.data));
      ws.onclose = (e) => {
        setOnline(false);
        if (e.reason === 'logout') location.href = '/login';
        else schedule();
      };
    }
    const wake = () => { if (!ws || ws.readyState > 1) { clearTimeout(timer); retry = 0; connect(); } };
    window.addEventListener('online', wake);
    connect();
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener('online', wake); ws?.close(); };
  }, [url]);
  return null;
}
