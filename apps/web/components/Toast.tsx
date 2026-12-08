'use client';
import { useSyncExternalStore } from 'react';

// Short confirmations ("Gespeichert") at the bottom of the screen. toast() works from any client code.
type Item = { id: number; text: string; error?: boolean };
let items: Item[] = [];
let next = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function toast(text: string, error = false) {
  const id = ++next;
  items = [...items.filter((i) => i.text !== text), { id, text, error }].slice(-3);
  emit();
  setTimeout(() => { items = items.filter((i) => i.id !== id); emit(); }, error ? 6000 : 2500);
}

export function Toaster() {
  const list = useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => items, () => items);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((i) => <div key={i.id} className={`toast${i.error ? ' error' : ''}`}>{i.text}</div>)}
    </div>
  );
}
