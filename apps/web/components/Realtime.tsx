'use client';
import { useEffect, useRef, useSyncExternalStore } from 'react';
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

// Presence of others (from realtime: snapshot on connect, then changes) and my own dnd/offline flags, re-sent on every connect.
type Presence = 'online' | 'dnd' | 'offline';
let presence: Record<string, Presence> = {};
const presenceSubs = new Set<() => void>();
export const usePresence = (id: string) => useSyncExternalStore((f) => (presenceSubs.add(f), () => presenceSubs.delete(f)), () => presence[id] ?? 'offline', () => 'offline' as Presence);
let socket: WebSocket | null = null, myDnd = false, myOffline = false;
export function setMyDnd(on: boolean) {
  myDnd = on;
  if (socket?.readyState === 1) socket.send(JSON.stringify({ type: 'dnd', on }));
}
export function setMyOffline(on: boolean) {
  myOffline = on;
  if (socket?.readyState === 1) socket.send(JSON.stringify({ type: 'offline', on }));
}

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
      try {
        const r = await fetch('/api/realtime', { cache: 'no-store' });
        const j = await r.json() as { token: string; build?: string };
        // a deploy happened: this tab's server actions are dead, reload (not mid-call: the call survives on LiveKit)
        if (j.build !== process.env.BUILD_TAG && !location.pathname.includes('/call/')) return location.reload();
        token = j.token;
      } catch { setOnline(false); return schedule(); }
      ws = new WebSocket(`${socketUrl(url)}?token=${encodeURIComponent(token)}${myOffline ? '&offline=1' : ''}`);
      socket = ws;
      ws.onopen = () => { retry = 0; setOnline(true); presence = {}; if (myDnd) setMyDnd(true); emit({ type: 'open' }); };
      ws.onmessage = (m) => {
        const e = JSON.parse(m.data) as ClientEvent;
        if (e.type === 'presence') { presence = { ...presence, ...e.states }; presenceSubs.forEach((f) => f()); }
        emit(e);
      };
      ws.onclose = (e) => {
        setOnline(false);
        presence = {}; presenceSubs.forEach((f) => f());
        if (e.reason === 'logout') location.href = '/login';
        else schedule();
      };
    }
    const wake = () => { if (!ws || ws.readyState > 1) { clearTimeout(timer); retry = 0; connect(); } };
    // Tell realtime this device is the one in use (rings only the last active device), at most once a minute.
    let lastSent = 0;
    const active = () => { const n = Date.now(); if (n - lastSent > 60_000 && ws?.readyState === 1) { lastSent = n; ws.send('{"type":"active"}'); } };
    window.addEventListener('focus', active);
    window.addEventListener('keydown', active);
    window.addEventListener('pointerdown', active);
    window.addEventListener('online', wake);
    connect();
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener('online', wake); window.removeEventListener('focus', active); window.removeEventListener('keydown', active); window.removeEventListener('pointerdown', active); ws?.close(); };
  }, [url]);
  return null;
}

// Presence dot for an avatar: green online, moon in "do not disturb", hollow offline.
export function PresenceDot({ id }: { id: string }) {
  const p = usePresence(id);
  return p === 'dnd' ? <span className="status-dot moon" aria-hidden>☾</span> : <span className={`status-dot${p === 'offline' ? ' off' : ''}`} aria-hidden />;
}
