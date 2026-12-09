'use client';
import { useEffect, useRef, useState } from 'react';
import { desktop } from '@/lib/desktop';
import { fresh, render, type Stroke } from '@/lib/annotations';

// Shown only by the desktop app: a transparent, click-through window over the shared screen,
// so the sharer sees the strokes on their real screen. Strokes come from the call window via the app:
// polled on Windows/macOS, pushed into __overlay by the Linux overlay process (no Tauri IPC there).
declare global { interface Window { __overlay?: (s: Stroke[]) => void; __probe?: (on: boolean) => void } }

export default function Overlay() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [probe, setProbe] = useState(false);
  useEffect(() => {
    let since = 0, strokes: Stroke[] = [];
    let frame = 0;
    const draw = () => { if (!frame) frame = requestAnimationFrame(paint); }; // at most once per frame
    const paint = () => {
      frame = 0;
      const c = canvas.current!, dpr = devicePixelRatio || 1, w = innerWidth, h = innerHeight;
      // Resizing reallocates the canvas and flickers: only when the size changed, else just clear.
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      const ctx = c.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      render(ctx, fresh(strokes), w, h);
    };
    const iv = setInterval(async () => {
      const r = await desktop('overlay_strokes', { since }) as [number, Stroke[]] | null;
      if (r) [since, strokes] = r;
      if (r || strokes.some((s) => s.tool === 'laser')) draw(); // lasers fade between updates
    }, 50);
    window.__overlay = (s) => { strokes = s; draw(); };
    window.__probe = setProbe;
    addEventListener('resize', draw);
    return () => { clearInterval(iv); cancelAnimationFrame(frame); removeEventListener('resize', draw); };
  }, []);
  return <>
    <style>{'html,body{background:transparent!important;overflow:hidden}:root{color-scheme:normal!important}'}</style>
    {/* Linux: the app looks for this in its own capture to learn which monitor is shared */}
    {probe && <div style={{ position: 'fixed', left: 0, top: 0, width: 12, height: 12, background: '#f0f' }} />}
    <canvas ref={canvas} style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', pointerEvents: 'none' }} />
  </>;
}
