'use client';
// Every popup is a <details className="menu">: a click outside or Escape closes the open ones.
import { useEffect } from 'react';

export function MenuCloser() {
  useEffect(() => {
    const close = (keep?: EventTarget | null) => document.querySelectorAll<HTMLDetailsElement>('details.menu[open]')
      .forEach((d) => { if (!(keep instanceof Node && d.contains(keep))) d.open = false; });
    const down = (e: PointerEvent) => close(e.target);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key); };
  }, []);
  return null;
}
