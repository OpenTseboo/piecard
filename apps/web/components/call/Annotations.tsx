'use client';
import { useEffect, useRef, useState } from 'react';
import { RoomEvent, type Participant, type Room } from 'livekit-client';
import { sendMessage } from '@/app/(app)/actions';
import { desktop } from '@/lib/desktop';
import { apply, COLORS, contentBox, decode, encode, fresh, hits, render, type Color, type Ev, type Pt, type Stroke, type Tool } from '@/lib/annotations';
import { useT } from '../I18n';
import { Icon } from '../ui';

type Cursor = { x: number; y: number; color: Color; name: string; guest: boolean; at: number };
const TOOLS: [Tool, Parameters<typeof Icon>[0]['name']][] = [
  ['pointer', 'pointer'], ['laser', 'laser'], ['pen', 'pen'], ['highlighter', 'highlighter'], ['arrow', 'arrow'], ['rect', 'rect'], ['text', 'text'], ['eraser', 'eraser'],
];
const te = new TextEncoder(), td = new TextDecoder();

export type Peer = { identity: string; name?: string; attributes: Record<string, string> };
// What drawing needs from a call: livekit-client in the browser (liveKitWire), the desktop app's native call on Linux (NativeCall).
export type Wire = {
  me: string;
  send: (topic: string, data: Uint8Array<ArrayBuffer>, opts: { reliable: boolean; to?: string[] }) => void;
  setAttrs: (attrs: Record<string, string>) => void;
  onData: (cb: (payload: Uint8Array, from: Peer, topic?: string) => void) => () => void;
  onJoin: (cb: (identity: string) => void) => () => void;
};

export const liveKitWire = (room: Room): Wire => ({
  me: room.localParticipant.identity,
  send: (topic, data, { reliable, to }) => { room.localParticipant.publishData(data, { reliable, topic, destinationIdentities: to }).catch(() => {}); },
  setAttrs: (attrs) => { room.localParticipant.setAttributes(attrs).catch(() => {}); },
  onData: (cb) => {
    const f = (payload: Uint8Array, p?: Participant, _k?: unknown, topic?: string) => { if (p) cb(payload, { identity: p.identity, name: p.name, attributes: p.attributes }, topic); };
    room.on(RoomEvent.DataReceived, f);
    return () => { room.off(RoomEvent.DataReceived, f); };
  },
  onJoin: (cb) => {
    const f = (p: Participant) => cb(p.identity);
    room.on(RoomEvent.ParticipantConnected, f);
    return () => { room.off(RoomEvent.ParticipantConnected, f); };
  },
});

// The shared screen: a <video> in the browser, a <canvas> with JPEG frames in the Linux app.
type Media = HTMLVideoElement | HTMLCanvasElement;
const size = (m: Media) => m instanceof HTMLVideoElement ? [m.videoWidth, m.videoHeight] : [m.width, m.height];

// Overlay over the shared screen: strokes for everyone, the toolbar and pointer input only in draw mode.
// baked: the sharer's capture already shows the strokes (Linux app overlay), so only the stroke I am drawing is drawn here.
export function Annotations({ wire, shareKey, video, drawing, canClear, sharerId, conversationId, baked }: {
  wire: Wire; shareKey: string; video: Media | null; drawing: boolean; canClear: boolean; sharerId: string; conversationId: string; baked: boolean;
}) {
  const t = useT();
  const me = { identity: wire.me };
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState<Color>('red');
  const [box, setBox] = useState({ x: 0, y: 0, w: 0, h: 0 });
  const [cursors, setCursors] = useState<Record<string, Cursor>>({});
  const [text, setText] = useState<{ at: Pt; value: string } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<{ id: string; buf: Pt[]; shape: boolean } | null>(null);
  const mine = useRef(strokes); mine.current = strokes;
  const lastCursor = useRef(0);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const send = (ev: Ev, to?: string[]) => wire.send('draw', encode(ev), { reliable: true, to });
  const local = (ev: Ev) => { setStrokes((s) => apply(s, ev, { id: me.identity, canClear })); send(ev); };
  const allowed = (p: Peer) => p.attributes.admin === '1' || p.identity === sharerId;

  useEffect(() => setStrokes([]), [shareKey]); // a new share starts blank

  // Desktop app: the sharer also sees the strokes on the real screen (overlay window, apps/desktop).
  // The shared frame size tells the app which monitor I share.
  // The app answers whether my capture shows the overlay; others then skip drawing the strokes a second time.
  const bakedSent = useRef(false);
  useEffect(() => {
    if (me.identity !== sharerId) return;
    desktop('overlay', { strokes, screen: video && box.w ? size(video) : null }).then((b) => {
      if (!!b !== bakedSent.current) { bakedSent.current = !!b; wire.setAttrs({ overlay: b ? '1' : '' }); }
    });
  }, [strokes, sharerId, me.identity, video, box]); // eslint-disable-line react-hooks/exhaustive-deps

  // Laser strokes: redraw while they fade, drop them once gone.
  const [, tick] = useState(0);
  const lasers = strokes.some((s) => s.tool === 'laser');
  useEffect(() => {
    if (!lasers) return;
    const iv = setInterval(() => { tick((n) => n + 1); setStrokes((s) => { const f = fresh(s); return f.length === s.length ? s : f; }); }, 50);
    return () => clearInterval(iv);
  }, [lasers]);
  useEffect(() => () => { desktop('overlay', { strokes: null }); if (bakedSent.current) wire.setAttrs({ overlay: '' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Remote events, cursors, and the snapshot for late joiners (sent by the sharer).
  useEffect(() => {
    const onData = (payload: Uint8Array, p: Peer, topic?: string) => {
      // Guests draw only when their link allows it (the token carries draw=1).
      if ( (p.attributes.guest === '1' && p.attributes.draw !== '1' && (topic === 'draw' || topic === 'cursor'))) return;
      if (topic === 'draw') { const ev = decode(payload); if (ev) setStrokes((s) => apply(s, ev, { id: p.identity, canClear: allowed(p) })); }
      if (topic === 'cursor') {
        try {
          const c = JSON.parse(td.decode(payload));
          setCursors((m) => ({ ...m, [p.identity]: { x: +c.x, y: +c.y, color: c.color in COLORS ? c.color : 'red', name: p.name ?? '?', guest: p.attributes.guest === '1', at: Date.now() } }));
        } catch { /* ignore */ }
      }
    };
    const onJoin = (id: string) => { if (me.identity === sharerId) send({ t: 'snap', strokes: mine.current.filter((s) => s.tool !== 'laser') }, [id]); };
    const offData = wire.onData(onData), offJoin = wire.onJoin(onJoin);
    const sweep = setInterval(() => setCursors((m) => Object.fromEntries(Object.entries(m).filter(([, c]) => Date.now() - c.at < 3000))), 1000);
    return () => { offData(); offJoin(); clearInterval(sweep); };
  }, [wire, sharerId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow the visible video area.
  useEffect(() => {
    if (!video) return;
    const fit = () => { const [w, h] = size(video); setBox(contentBox(video.clientWidth, video.clientHeight, w, h)); };
    const ro = new ResizeObserver(fit);
    ro.observe(video);
    video.addEventListener('resize', fit);
    video.addEventListener('loadedmetadata', fit);
    fit();
    return () => { ro.disconnect(); video.removeEventListener('resize', fit); video.removeEventListener('loadedmetadata', fit); };
  }, [video]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !box.w) return;
    // Resize (which blanks the canvas) and redraw in the same frame, and only when the size changed: else every render flickers.
    const dpr = devicePixelRatio || 1, w = Math.round(box.w * dpr), h = Math.round(box.h * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.w, box.h);
    render(ctx, baked ? strokes.filter((s) => s.id === live.current?.id) : strokes, box.w, box.h);
  }); // every render: laser strokes fade over time

  // Pen points go out every 40 ms while drawing, so others see the stroke grow.
  useEffect(() => {
    const timer = setInterval(() => {
      const l = live.current;
      if (!l?.buf.length) return;
      const pts = l.shape ? [l.buf[l.buf.length - 1]] : l.buf;
      local({ t: 'pts', id: l.id, pts, ...(l.shape ? { replace: true as const } : {}) });
      l.buf = [];
    }, 40);
    return () => clearInterval(timer);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  const rel = (e: React.PointerEvent): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
  };
  const busy = (on: boolean) => {
    clearTimeout(idle.current);
    if (on) wire.setAttrs({ drawing: '1' });
    else idle.current = setTimeout(() => wire.setAttrs({ drawing: '0' }), 1500);
  };
  const erase = (p: Pt) => { for (const s of mine.current) if (s.author === me.identity && hits(s, p)) local({ t: 'del', id: s.id }); };

  function down(e: React.PointerEvent) {
    if (!drawing) return;
    const p = rel(e);
    if (tool === 'text') { setText({ at: p, value: '' }); return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === 'eraser') { erase(p); busy(true); return; }
    if (tool === 'pointer') return;
    const id = crypto.randomUUID();
    local({ t: 'add', s: { id, author: me.identity, tool, color, pts: [p] } });
    live.current = { id, buf: [], shape: tool === 'arrow' || tool === 'rect' };
    busy(true);
  }
  function move(e: React.PointerEvent) {
    if (!drawing) return;
    const p = rel(e);
    const now = performance.now();
    if (now - lastCursor.current > 33) {
      lastCursor.current = now;
      wire.send('cursor', te.encode(JSON.stringify({ x: p[0], y: p[1], color })), { reliable: false });
    }
    if (!(e.buttons & 1)) return;
    if (tool === 'eraser') erase(p);
    else live.current?.buf.push(p);
  }
  function up() {
    const l = live.current;
    if (l?.buf.length) local({ t: 'pts', id: l.id, pts: l.shape ? [l.buf[l.buf.length - 1]] : l.buf, ...(l.shape ? { replace: true as const } : {}) });
    live.current = null;
    tick((n) => n + 1); // baked: drop my finished stroke from the canvas, the capture shows it now
    busy(false);
  }
  const commitText = () => {
    if (text?.value.trim()) local({ t: 'add', s: { id: crypto.randomUUID(), author: me.identity, tool: 'text', color, pts: [text.at], text: text.value.trim().slice(0, 200) } });
    setText(null);
  };
  const undo = () => { const last = [...strokes].reverse().find((s) => s.author === me.identity && s.tool !== 'laser'); if (last) local({ t: 'del', id: last.id }); };

  async function save() {
    const [vw, vh] = video ? size(video) : [0, 0];
    if (!video || !vw) return;
    setStatus(t('draw.saving'));
    try {
      const c = document.createElement('canvas');
      c.width = vw; c.height = vh;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(video, 0, 0);
      render(ctx, strokes, c.width, c.height);
      const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no()), 'image/png'));
      const name = `annotation-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.png`;
      const res = await fetch(`/api/upload?c=${conversationId}&name=${encodeURIComponent(name)}`, { method: 'POST', body: blob, headers: { 'content-type': 'image/png' } });
      if (!res.ok) throw new Error(String(res.status));
      const { id } = await res.json();
      await sendMessage(conversationId, crypto.randomUUID(), t('draw.savedText', { n: strokes.length }), { attachmentIds: [id] });
      setStatus(t('draw.saved'));
    } catch { setStatus(t('error.generic')); }
    setTimeout(() => setStatus(null), 4000);
  }

  return (
    <>
      {drawing && (
        <div role="toolbar" aria-label={t('draw.tools')} className="draw-bar">
          {TOOLS.map(([k, icon]) => (
            <button key={k} type="button" aria-label={t(`draw.${k}`)} aria-pressed={tool === k} className="draw-tool" onClick={() => setTool(k)}><Icon name={icon} size={18} /></button>
          ))}
          <span className="draw-sep" />
          {(Object.keys(COLORS) as Color[]).map((k) => (
            <button key={k} type="button" aria-label={t(`draw.${k}`)} aria-pressed={color === k} className="draw-color" style={{ background: COLORS[k] }} onClick={() => setColor(k)} />
          ))}
          <span className="draw-sep" />
          <button type="button" className="draw-tool" aria-label={t('draw.undo')} onClick={undo}><Icon name="undo" size={18} /></button>
          {canClear && <button type="button" className="draw-text" onClick={() => local({ t: 'clear' })}>{t('draw.clear')}</button>}
          <button type="button" className="draw-save" onClick={save} disabled={!strokes.length}><Icon name="save" />{t('draw.save')}</button>
        </div>
      )}
      <div className="draw-layer" style={{ left: box.x, top: box.y, width: box.w, height: box.h, pointerEvents: drawing ? 'auto' : 'none', touchAction: drawing ? 'none' : undefined, cursor: drawing ? (tool === 'text' ? 'text' : 'crosshair') : undefined }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <canvas ref={canvas} style={{ width: '100%', height: '100%' }} aria-hidden="true" />
        {Object.entries(cursors).map(([id, c]) => (
          <div key={id} className="draw-cursor" style={{ left: `${c.x * 100}%`, top: `${c.y * 100}%`, color: COLORS[c.color] }}>
            <Icon name="pointer" size={16} />
            <span className="draw-name" style={{ background: COLORS[c.color] }}>{c.name}{c.guest && ` · ${t('draw.guest')}`}</span>
          </div>
        ))}
        {text && (
          <input className="draw-input" autoFocus aria-label={t('draw.textInput')} style={{ left: `${text.at[0] * 100}%`, top: `${text.at[1] * 100}%`, color: COLORS[color] }}
            value={text.value} maxLength={200} onChange={(e) => setText({ ...text, value: e.target.value })}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitText(); } if (e.key === 'Escape') setText(null); }}
            onBlur={commitText} />
        )}
      </div>
      {status && <div className="draw-status" role="status">{status}</div>}
    </>
  );
}
