'use client';

// DTMF codes: 0-9 are 0-9, * is 10, # is 11.
export const dtmfCode = (d: string) => (d === '*' ? 10 : d === '#' ? 11 : Number(d));

export function Dialpad({ onDigit, label }: { onDigit: (digit: string) => void; label: string }) {
  return (
    <div className="dialpad" role="group" aria-label={label}>
      {[...'123456789*0#'].map((d) => <button key={d} type="button" onClick={() => onDigit(d)}>{d}</button>)}
    </div>
  );
}
