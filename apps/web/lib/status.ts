// Status text and "remind me later": pure helpers for server and client.

export const STATUS_MAX = 80;

// The status others see: none once statusUntil has passed (nothing clears the columns, readers check the time).
export const liveStatus = (text: string | null, until: Date | string | null, now = new Date()) =>
  text && (!until || new Date(until) > now) ? text : null;

// Offered durations, in device time: [key, ISO]. 'today' ends at midnight.
export function statusUntil(key: string, now = new Date()): string | null {
  const d = new Date(now);
  if (key === 'h1') return new Date(now.getTime() + 3_600_000).toISOString();
  if (key === 'today') { d.setHours(24, 0, 0, 0); return d.toISOString(); }
  if (key === 'week') { d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); d.setHours(0, 0, 0, 0); return d.toISOString(); } // next Monday 00:00
  return null; // 'never'
}

// Reminder choices: 20 min, 1 h, 3 h, tomorrow 09:00 (device time).
export function remindAt(key: 'm20' | 'h1' | 'h3' | 'tomorrow', now = new Date()): string {
  if (key === 'tomorrow') { const d = new Date(now); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.toISOString(); }
  return new Date(now.getTime() + { m20: 20, h1: 60, h3: 180 }[key] * 60_000).toISOString();
}
