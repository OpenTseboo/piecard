// "vor 5 Minuten" / "5 minutes ago" via Intl; null gives a dash.
export function ago(d: Date | string | null, locale: string) {
  if (!d) return '–';
  const s = (new Date(d).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, sec] of [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60]] as const) {
    if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), unit);
  }
  return rtf.format(0, 'second'); // "jetzt" / "now"
}
