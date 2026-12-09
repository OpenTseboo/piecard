'use client';
import { useEffect, useState } from 'react';
import { Row } from '@/components/SettingsUi';

// The desktop app appends PieCard/<version> to its user agent (apps/desktop main.rs user_agent);
// ponytail: macOS has a fixed UA without the number, so it shows only "PieCard App" there.
export function DesktopVersion({ label }: { label: string }) {
  const [v, setV] = useState<string | null>(null);
  useEffect(() => {
    const m = navigator.userAgent.match(/PieCard(?:\/([\d.]+))?/);
    if (m) setV(m[1] ?? 'PieCard App');
  }, []);
  return v && <Row label={label}>{v}</Row>;
}
