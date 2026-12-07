'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';

export function SettingsLink({ href, children }: { href: string; children: React.ReactNode }) {
  const current = usePathname() === href;
  // Phones show the nav as a scrolling strip: keep the current section visible.
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => { if (current) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [current]);
  return <Link ref={ref} href={href} className="nav-item" aria-current={current ? 'page' : undefined}>{children}</Link>;
}
