'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from './I18n';

// ponytail: curated set with German/English keywords instead of the full Unicode list (no dependency).
// Add rows here when people miss one.
const EMOJI: [string, string][] = [
  ['👍', 'daumen hoch thumbs up ok gut good'], ['👎', 'daumen runter thumbs down schlecht bad'], ['❤️', 'herz heart liebe love'],
  ['😂', 'lachen laugh lol tränen tears'], ['✅', 'häkchen check erledigt done ok'], ['🙏', 'danke thanks bitte please'],
  ['🎉', 'party feiern celebrate tada'], ['🚀', 'rakete rocket launch start'], ['👀', 'augen eyes schaue look'],
  ['🔥', 'feuer fire heiß hot'], ['💯', 'hundert hundred perfekt perfect'], ['👏', 'klatschen clap applaus applause'],
  ['😊', 'lächeln smile froh happy'], ['😀', 'grinsen grin'], ['😅', 'schwitzen sweat puh phew'], ['🤣', 'rofl lachen laugh'],
  ['😉', 'zwinkern wink'], ['😍', 'verliebt love eyes'], ['🤔', 'denken think hmm'], ['😮', 'staunen wow surprised'],
  ['😢', 'traurig sad weinen cry'], ['😭', 'heulen sob cry'], ['😡', 'wütend angry'], ['😬', 'grimasse grimace oops'],
  ['🙈', 'affe monkey nicht sehen see no'], ['🤷', 'achselzucken shrug weiß nicht dunno'], ['🤝', 'handschlag handshake deal'],
  ['💪', 'stark strong muskel muscle'], ['👌', 'ok perfekt perfect'], ['✌️', 'peace victory frieden'], ['🙌', 'hurra hooray hände hands'],
  ['👋', 'winken wave hallo hello tschüss bye'], ['☕', 'kaffee coffee pause break'], ['🍕', 'pizza essen food'], ['🍻', 'bier beer prost cheers'],
  ['⭐', 'stern star'], ['✨', 'funkeln sparkles neu new'], ['⚡', 'blitz lightning schnell fast'], ['💡', 'idee idea lampe bulb'],
  ['📌', 'pin anheften wichtig important'], ['📎', 'büroklammer paperclip anhang attachment'], ['📅', 'kalender calendar termin date'],
  ['⏰', 'wecker alarm zeit time'], ['🐛', 'bug fehler käfer'], ['🛠️', 'werkzeug tools fix reparieren'], ['🧪', 'test labor lab'],
  ['❌', 'kreuz x nein no falsch wrong'], ['⚠️', 'warnung warning achtung'], ['❓', 'frage question'], ['❗', 'ausrufezeichen exclamation wichtig'],
  ['➕', 'plus mehr more'], ['🔴', 'rot red'], ['🟢', 'grün green'], ['🟡', 'gelb yellow'], ['💬', 'sprechblase speech chat'],
  ['🎯', 'ziel target treffer'], ['🏁', 'ziel flagge finish'], ['🥳', 'feiern party celebrate'], ['😎', 'cool sonnenbrille sunglasses'],
  ['🤯', 'kopf explodiert mind blown'], ['😴', 'schlafen sleep müde tired'], ['🙃', 'umgedreht upside down ironie'],
];

const RECENT = 'pc_recent_emoji';
export const recentEmoji = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT) ?? '[]'); } catch { return []; } };
const remember = (e: string) => localStorage.setItem(RECENT, JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 16)));

// Popover grid. Esc or a click outside closes; arrow keys move between buttons.
export function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const [recent] = useState(recentEmoji);
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [onClose]);
  const pick = (e: string) => { remember(e); onPick(e); onClose(); };
  const found = q ? EMOJI.filter(([e, k]) => k.includes(q.toLowerCase()) || e === q) : EMOJI;
  const grid = (list: string[]) => (
    <div className="emoji-grid">{list.map((e) => <button key={e} type="button" aria-label={e} onClick={() => pick(e)}>{e}</button>)}</div>
  );
  return (
    <div className="emoji-picker" ref={box} role="dialog" aria-label={t('emoji.all')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
        const btns = [...box.current!.querySelectorAll<HTMLButtonElement>('.emoji-grid button')];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 8, ArrowUp: -8 }[e.key];
        if (step && (i >= 0 || e.key === 'ArrowDown')) { e.preventDefault(); btns[Math.max(0, Math.min(btns.length - 1, i + step))]?.focus(); }
      }}>
      <input autoFocus type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('emoji.search')} aria-label={t('emoji.search')} />
      {!q && recent.length > 0 && <><div className="section-label">{t('emoji.recent')}</div>{grid(recent)}</>}
      {!q && <div className="section-label">{t('emoji.all')}</div>}
      {found.length ? grid(found.map(([e]) => e)) : <p className="faint" style={{ margin: 8 }}>{t('emoji.none')}</p>}
    </div>
  );
}
