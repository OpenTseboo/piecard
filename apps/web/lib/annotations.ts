// Drawings on a shared screen. Coordinates are 0–1 relative to the shared surface, so they fit any size.
// Events travel over the LiveKit data channel (E2EE-encrypted by LiveKit); every client applies them with apply().

export type Tool = 'pointer' | 'laser' | 'pen' | 'highlighter' | 'arrow' | 'rect' | 'text' | 'eraser';
export type Color = 'red' | 'yellow' | 'green' | 'blue';
export const COLORS: Record<Color, string> = { red: '#EF4444', yellow: '#FACC15', green: '#22C55E', blue: '#3B82F6' };
export type Pt = [number, number];
export type Stroke = { id: string; author: string; tool: 'pen' | 'laser' | 'highlighter' | 'arrow' | 'rect' | 'text'; color: Color; pts: Pt[]; text?: string; at?: number };

// Laser strokes fade out and vanish LASER_MS after their last point. `at` is set locally on receipt (own clock).
export const LASER_MS = 3000;
export const fresh = (strokes: Stroke[], now = Date.now()) => strokes.filter((s) => s.tool !== 'laser' || now - (s.at ?? 0) < LASER_MS);

export type Ev =
  | { t: 'add'; s: Stroke }
  | { t: 'pts'; id: string; pts: Pt[]; replace?: true } // pen: append; arrow/rect: new end point
  | { t: 'del'; id: string } // undo and eraser
  | { t: 'clear' }
  | { t: 'snap'; strokes: Stroke[] }; // full state for late joiners, sent by the sharer

export type Sender = { id: string; canClear: boolean };

// Applies a remote or local event. Only own strokes can change; clear and snapshot need canClear (sharer, room admin).
export function apply(strokes: Stroke[], ev: Ev, by: Sender): Stroke[] {
  const own = (id: string) => strokes.find((s) => s.id === id)?.author === by.id;
  switch (ev.t) {
    case 'add': return ev.s.author === by.id && !strokes.some((s) => s.id === ev.s.id) ? [...strokes, ev.s.tool === 'laser' ? { ...ev.s, at: Date.now() } : ev.s] : strokes;
    case 'pts': return own(ev.id) ? strokes.map((s) => (s.id !== ev.id ? s : { ...s, pts: ev.replace ? [s.pts[0], ...ev.pts] : [...s.pts, ...ev.pts], ...(s.tool === 'laser' && { at: Date.now() }) })) : strokes;
    case 'del': return own(ev.id) ? strokes.filter((s) => s.id !== ev.id) : strokes;
    case 'clear': return by.canClear ? [] : strokes;
    case 'snap': return by.canClear ? ev.strokes : strokes;
  }
}

const te = new TextEncoder(), td = new TextDecoder();
export const encode = (ev: Ev) => te.encode(JSON.stringify(ev));
export function decode(bytes: Uint8Array): Ev | null {
  try { const ev = JSON.parse(td.decode(bytes)); return ev && typeof ev.t === 'string' ? ev : null; } catch { return null; }
}

// Box of the visible video inside an element with object-fit: contain.
export function contentBox(elW: number, elH: number, vidW: number, vidH: number) {
  if (!vidW || !vidH) return { x: 0, y: 0, w: elW, h: elH };
  const scale = Math.min(elW / vidW, elH / vidH);
  const w = vidW * scale, h = vidH * scale;
  return { x: (elW - w) / 2, y: (elH - h) / 2, w, h };
}

const distToSeg = (p: Pt, a: Pt, b: Pt) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  const k = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dy);
};

// Eraser hit test in relative units.
export function hits(s: Stroke, p: Pt, tol = 0.015): boolean {
  if (s.tool === 'text') return Math.abs(p[1] - s.pts[0][1]) < 0.03 && p[0] >= s.pts[0][0] - tol && p[0] <= s.pts[0][0] + (s.text?.length ?? 0) * 0.012;
  if (s.tool === 'rect' && s.pts.length > 1) {
    const [[x1, y1], [x2, y2]] = [s.pts[0], s.pts[s.pts.length - 1]];
    const c: Pt[] = [[x1, y1], [x2, y1], [x2, y2], [x1, y2], [x1, y1]];
    return c.slice(1).some((b, i) => distToSeg(p, c[i], b) < tol);
  }
  if (s.pts.length === 1) return Math.hypot(p[0] - s.pts[0][0], p[1] - s.pts[0][1]) < tol;
  return s.pts.slice(1).some((b, i) => distToSeg(p, s.pts[i], b) < tol);
}

// Draws all strokes onto ctx in a w × h box (pixels).
export function render(ctx: CanvasRenderingContext2D, strokes: Stroke[], w: number, h: number) {
  const unit = Math.max(1, Math.min(w, h) / 400);
  for (const s of strokes) {
    const pts = s.pts.map(([x, y]) => [x * w, y * h] as const);
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = COLORS[s.color] ?? COLORS.red;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = (s.tool === 'highlighter' ? 7 : 1.6) * unit;
    if (s.tool === 'highlighter') ctx.globalAlpha = 0.35;
    if (s.tool === 'laser') { // full for 2 s, then fades over the last second
      ctx.globalAlpha = Math.max(0, Math.min(1, (LASER_MS - (Date.now() - (s.at ?? 0))) / 1000));
      ctx.lineWidth = 2.2 * unit;
      ctx.shadowColor = ctx.strokeStyle as string;
      ctx.shadowBlur = 6 * unit;
    }
    if (s.tool === 'text') {
      ctx.font = `600 ${Math.round(9 * unit)}px Inter, system-ui, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 2.5 * unit;
      ctx.strokeStyle = 'rgba(0,0,0,.6)';
      ctx.strokeText(s.text ?? '', pts[0][0], pts[0][1]);
      ctx.fillText(s.text ?? '', pts[0][0], pts[0][1]);
    } else if (s.tool === 'rect' && pts.length > 1) {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]);
    } else if (s.tool === 'arrow' && pts.length > 1) {
      const [a, b] = [pts[0], pts[pts.length - 1]];
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), head = 6 * unit;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      ctx.moveTo(b[0] - head * Math.cos(ang - 0.5), b[1] - head * Math.sin(ang - 0.5)); ctx.lineTo(b[0], b[1]);
      ctx.lineTo(b[0] - head * Math.cos(ang + 0.5), b[1] - head * Math.sin(ang + 0.5));
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (const p of pts.length > 1 ? pts.slice(1) : pts) ctx.lineTo(p[0] + (pts.length > 1 ? 0 : 0.01), p[1]);
      ctx.stroke();
    }
    ctx.restore();
  }
}
