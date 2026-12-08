// Building blocks of every settings page: a page head, groups (cards) of rows with label and hint on the left, control on the right.
import type { ReactNode } from 'react';

export const SetPage = ({ title, intro, actions, children, wide }: { title: string; intro?: string; actions?: ReactNode; children: ReactNode; wide?: boolean }) => (
  <main className={`page set-page${wide ? ' wide' : ''}`}>
    <header className="set-head">
      <div className="grow"><h1>{title}</h1>{intro && <p className="muted">{intro}</p>}</div>
      {actions}
    </header>
    {children}
  </main>
);

export const Group = ({ title, hint, children, footer, danger }: { title?: string; hint?: string; children: ReactNode; footer?: ReactNode; danger?: boolean }) => (
  <section className={`set-group${danger ? ' danger' : ''}`}>
    {title && <div className="set-group-head"><h2>{title}</h2>{hint && <p className="faint">{hint}</p>}</div>}
    {children}
    {footer && <div className="set-group-foot">{footer}</div>}
  </section>
);

// htmlFor ties the label to a single control; without it the row is a plain group of controls.
export const Row = ({ label, hint, htmlFor, children, block }: { label: ReactNode; hint?: ReactNode; htmlFor?: string; children?: ReactNode; block?: boolean }) => (
  <div className={`set-row${block ? ' block' : ''}`}>
    <div className="set-label">
      {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span>{label}</span>}
      {hint && <span className="faint">{hint}</span>}
    </div>
    {children && <div className="set-control">{children}</div>}
  </div>
);

export const Switch = ({ id, name, checked, defaultChecked, onChange, disabled, label }: {
  id?: string; name?: string; checked?: boolean; defaultChecked?: boolean; onChange?: (on: boolean) => void; disabled?: boolean; label?: string;
}) => (
  <input type="checkbox" role="switch" className="switch" id={id} name={name} checked={checked} defaultChecked={defaultChecked} disabled={disabled}
    aria-label={label} onChange={onChange && ((e) => onChange(e.target.checked))} />
);
