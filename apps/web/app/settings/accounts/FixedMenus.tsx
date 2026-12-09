'use client';
import { useEffect } from 'react';

// The table scrolls sideways, so an absolute row menu gets clipped. Open menus become fixed to the
// viewport instead, opening upwards when there is no room below; scrolling or resizing closes them.
// Mounted inside the table, so it only runs on this page.
export function FixedMenus() {
  useEffect(() => {
    const sel = '.table-wrap details.menu';
    const place = (e: Event) => {
      const d = e.target as HTMLDetailsElement;
      if (!d.matches?.(sel) || !d.open) return;
      const list = d.querySelector<HTMLElement>(':scope > .menu-list');
      if (!list) return;
      const r = d.getBoundingClientRect(), vw = document.documentElement.clientWidth;
      const below = innerHeight - r.bottom - 12 >= list.offsetHeight;
      Object.assign(list.style, {
        position: 'fixed', left: 'auto', right: `${vw - r.right}px`,
        top: below ? `${r.bottom + 4}px` : 'auto', bottom: below ? 'auto' : `${innerHeight - r.top + 4}px`,
      });
    };
    const close = (e: Event) => {
      if (e.target instanceof Node && (e.target as Element).closest?.('.menu-list')) return;
      document.querySelectorAll<HTMLDetailsElement>(`${sel}[open]`).forEach((d) => { d.open = false; });
    };
    // A fixed menu would otherwise stay open over the page: a pick or a click elsewhere closes it.
    const click = (e: MouseEvent) => {
      const t = e.target as Element;
      document.querySelectorAll<HTMLDetailsElement>(`${sel}[open]`).forEach((d) => {
        if (!d.contains(t)) d.open = false;
        else if (t.closest('.menu-list a, .menu-list button')) setTimeout(() => { d.open = false; }); // after the submit started
      });
    };
    document.addEventListener('toggle', place, true);
    document.addEventListener('click', click);
    addEventListener('scroll', close, true);
    addEventListener('resize', close);
    return () => {
      document.removeEventListener('toggle', place, true); document.removeEventListener('click', click);
      removeEventListener('scroll', close, true); removeEventListener('resize', close);
    };
  }, []);
  return null;
}
