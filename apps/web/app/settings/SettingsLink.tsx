'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function SettingsLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} className="nav-item" aria-current={usePathname() === href ? 'page' : undefined}>{children}</Link>;
}
