'use client';
import { useEffect, useRef, useState } from 'react';
import { RoomEvent, type Participant, type Room } from 'livekit-client';
import { sendMessage } from '@/app/(app)/actions';
import { desktop } from '@/lib/desktop';
import { apply, COLORS, contentBox, decode, encode, hits, render, type Color, type Ev, type Pt, type Stroke, type Tool } from '@/lib/annotations';
import { useT } from '../I18n';
import { Icon } from '../ui';

type Cursor = { x: number; y: number; color: Color; name: string; guest: boolean; at: number };
const TOOLS: [Tool, Parameters<typeof Icon>[0]['name']][] = [
  ['pointer', 'pointer'], ['pen', 'pen'], ['highlighter', 'highlighter'], ['arrow', 'arrow'], ['rect', 'rect'], ['text', 'text'], ['eraser', 'eraser'],
];
const te = new TextEncoder(), td = new TextDecoder();

// Overlay over the shared screen: strokes for everyone, the toolbar and pointer input only in draw mode.
export function Annotations({ room, shareKey, video, drawing, canClear, sharerId, conversationId }: {
  room: Room; shareKey: string; video: HTMLVideoElement | null; drawing: boolean; canClear: boolean; sharerId: string; conversationId: string;
}) {
  const t = useT();
  const me = room.localParticipant;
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

  const send = (ev: Ev, to?: string[]) => me.publishData(encode(ev), { reliable: true, topic: 'draw', destinationIdentities: to }).catch(() => {});
  const local = (ev: Ev) => { setStrokes((s) => apply(s, ev, { id: me.identity, canClear })); send(ev); };
  const allowed = (p: Participant) => p.attributes.admin === '1' || p.identity === sharerId;

  useEffect(() => setStrokes([]), [shareKey]); // a new share starts blank

  // Desktop app: the sharer also sees the strokes on the real screen (overlay window, apps/desktop).
  useEffect(() => { if (me.identity === sharerId) desktop('overlay', { strokes }); }, [strokes, sharerId, me.identity]);
  useEffect(() => () => { desktop('overlay', { strokes: null }); }, []);

  // Remote events, cursors, and the snapshot for late joiners (sent by the sharer).
  useEffect(() => {
    const onData = (payload: Uint8Array, p?: Participant, _k?: unknown, topic?: string) => {
      // Guests draw only when their link allows it (the token carries draw=1).
      if (!p || (p.attributes.guest === '1' && p.attributes.draw !== '1' && (topic === 'draw' || topic === 'cursor'))) return;
      if (topic === 'draw') { const ev = decode(payload); if (ev) setStrokes((s) => apply(s, ev, { id: p.identity, canClear: allowed(p) })); }
      if (topic === 'cursor') {
        try {
          const c = JSON.parse(td.decode(payload));
          setCursors((m) => ({ ...m, [p.identity]: { x: +c.x, y: +c.y, color: c.color in COLORS ? c.color : 'red', name: p.name ?? '?', guest: p.attributes.guest === '1', at: Date.now() } }));
        } catch { /* ignore */ }
      }
    };
    const onJoin = (p: Participant) => { if (me.identity === sharerId) send({ t: 'snap', strokes: mine.current }, [p.identity]); };
    room.on(RoomEvent.DataReceived, onData);
    room.on(RoomEvent.ParticipantConnected, onJoin);
    const sweep = setInterval(() => setCursors((m) => Object.fromEntries(Object.entries(m).filter(([, c]) => Date.now() - c.at < 3000))), 1000);
    return () => { room.off(RoomEvent.DataReceived, onData); room.off(RoomEvent.ParticipantConnected, onJoin); clearInterval(sweep); };
  }, [room, sharerId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow the visible video area.
  useEffect(() => {
    if (!video) return;
    const fit = () => setBox(contentBox(video.clientWidth, video.clientHeight, video.videoWidth, video.videoHeight));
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
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(box.w * dpr);
    c.height = Math.round(box.h * dpr);
    const ctx = c.getContext('2d')!;
    const id = requestAnimationFrame(() => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, box.w, box.h);
      render(ctx, strokes, box.w, box.h);
    });
    return () => cancelAnimationFrame(id);
  }, [strokes, box]);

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
    if (on) me.setAttributes({ drawing: '1' }).catch(() => {});
    else idle.current = setTimeout(() => me.setAttributes({ drawing: '0' }).catch(() => {}), 1500);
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
      me.publishData(te.encode(JSON.stringify({ x: p[0], y: p[1], color })), { reliable: false, topic: 'cursor' }).catch(() => {});
    }
    if (!(e.buttons & 1)) return;
    if (tool === 'eraser') erase(p);
    else live.current?.buf.push(p);
  }
  function up() {
    const l = live.current;
    if (l?.buf.length) local({ t: 'pts', id: l.id, pts: l.shape ? [l.buf[l.buf.length - 1]] : l.buf, ...(l.shape ? { replace: true as const } : {}) });
    live.current = null;
    busy(false);
  }
  const commitText = () => {
    if (text?.value.trim()) local({ t: 'add', s: { id: crypto.randomUUID(), author: me.identity, tool: 'text', color, pts: [text.at], text: text.value.trim().slice(0, 200) } });
    setText(null);
  };
  const undo = () => { const last = [...strokes].reverse().find((s) => s.author === me.identity); if (last) local({ t: 'del', id: last.id }); };

  async function save() {
    if (!video?.videoWidth) return;
    setStatus(t('draw.saving'));
    try {
      const c = document.createElement('canvas');
      c.width = video.videoWidth; c.height = video.videoHeight;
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
