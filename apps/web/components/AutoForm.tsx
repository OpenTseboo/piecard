'use client';
import { useRef } from 'react';
import { useT } from './I18n';
import { toast } from './Toast';

// Settings form that saves on every change (text fields after a short pause) and confirms with a toast.
// The action returns an error key to show instead of "Gespeichert".
export function AutoForm({ action, children, className = 'set-form' }: {
  action: (form: FormData) => Promise<string | void>; children: React.ReactNode; className?: string;
}) {
  const t = useT();
  const ref = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const submit = () => {
    clearTimeout(timer.current);
    const form = ref.current!;
    if (!form.checkValidity()) return form.reportValidity();
    action(new FormData(form)).then(
      (err) => toast(err ? t(err as Parameters<typeof t>[0]) : t('appearance.saved'), !!err),
      () => toast(t('common.saveFailed'), true),
    );
  };
  return (
    <form ref={ref} className={className} onSubmit={(e) => { e.preventDefault(); submit(); }}
      onChange={(e) => {
        const typed = /^(text|number|email|search|time)$/.test((e.target as unknown as HTMLInputElement).type);
        clearTimeout(timer.current);
        timer.current = setTimeout(submit, typed ? 800 : 0);
      }}>
      {children}
    </form>
  );
}
