'use client';
import { useEffect, useRef } from 'react';
import { desktop } from '@/lib/desktop';
import { fresh, render, type Stroke } from '@/lib/annotations';

// Shown only by the desktop app: a transparent, click-through window over the shared screen,
// so the sharer sees the strokes on their real screen. Strokes come from the call window via the app.
export default function Overlay() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let since = 0, strokes: Stroke[] = [];
    const draw = () => {
      const c = canvas.current!, dpr = devicePixelRatio || 1, w = innerWidth, h = innerHeight;
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      const ctx = c.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      render(ctx, fresh(strokes), w, h);
    };
    const iv = setInterval(async () => {
      const r = await desktop('overlay_strokes', { since }) as [number, Stroke[]] | null;
      if (r) [since, strokes] = r;
      if (r || strokes.some((s) => s.tool === 'laser')) draw(); // lasers fade between updates
    }, 50);
    addEventListener('resize', draw);
    return () => { clearInterval(iv); removeEventListener('resize', draw); };
  }, []);
  return <>
    <style>{'html,body{background:transparent!important;overflow:hidden}:root{color-scheme:normal!important}'}</style>
    <canvas ref={canvas} style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', pointerEvents: 'none' }} />
  </>;
}
