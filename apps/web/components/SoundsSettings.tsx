'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { deleteRingtone, saveSounds, setDnd } from '@/app/(app)/sounds';
import { BUILTIN, inDnd, usesOf, type Level, type Rule, type Sounds } from '@/lib/sounds';
import { useT } from './I18n';
import { toneName } from './Sounds';
import { playMessageSound, playTone } from './tones';
import { Group, Row, Switch } from './SettingsUi';
import { toast } from './Toast';
import { Icon } from './ui';

type Tone = { id: string; name: string; mime: string; size: number };
type Named = { id: string; name: string };
const META = { nordlicht: 'tone.metaNordlicht', glas: 'tone.metaGlas', puls: 'tone.metaPuls', welle: 'tone.metaWelle', retro: 'tone.metaRetro', klassik: 'tone.metaKlassik' } as const;
const EXT: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg' };

// Settings › Sounds & ringtones. Every change saves right away (debounced) and syncs to my other devices.
export function SoundsSettings({ initial, tones, people, rooms }: { initial: Sounds; tones: Tone[]; people: Named[]; rooms: Named[] }) {
  const t = useT();
  const router = useRouter();
  const [s, setS] = useState(initial);
  useEffect(() => setS(initial), [initial]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = (next: Sounds) => { setS(next); clearTimeout(timer.current); timer.current = setTimeout(() => saveSounds(next).then(() => toast(t('appearance.saved')), () => toast(t('common.saveFailed'), true)), 300); };

  const [playing, setPlaying] = useState<string | null>(null);
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  const preview = (id: string) => {
    stop.current();
    if (playing === id) return setPlaying(null);
    setPlaying(id);
    stop.current = playTone(id, s.volume, false);
    setTimeout(() => setPlaying((p) => (p === id ? null : p)), 8000);
  };

  const [over, setOver] = useState(false);
  const [error, setError] = useState(false);
  const upload = async (file?: File) => {
    if (!file) return;
    setError(false);
    const type = file.type || EXT[file.name.split('.').pop()?.toLowerCase() ?? ''] || 'application/octet-stream';
    const r = await fetch(`/api/ringtones?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'Content-Type': type } });
    if (!r.ok) return setError(true);
    router.refresh();
  };

  const allTones = [...BUILTIN.map((id) => ({ id, name: t(`tone.${id}`), meta: t(META[id]) })), ...tones.map((x) => ({ id: x.id, name: x.name, meta: '' }))];
  const nameOf = (id: string) => [...people, ...rooms].find((x) => x.id === id)?.name ?? '?';
  const remove = async (tone: Tone) => {
    const r = await deleteRingtone(tone.id);
    if (!r.ok) {
      const where = [...(r.uses!.default ? [t('sounds.std')] : []), ...r.uses!.rules.map((x) => nameOf(x.id))].join(', ');
      if (!confirm(t('sounds.confirmDelete', { where }))) return;
      await deleteRingtone(tone.id, true);
    }
    router.refresh();
  };
  const setRule = (id: string, patch: Partial<Rule>) => save({ ...s, rules: { ...s.rules, [id]: { ...s.rules[id], ...patch } } });
  const dropRule = (id: string) => { const { [id]: _, ...rules } = s.rules; save({ ...s, rules }); };
  const [perm, setPerm] = useState<NotificationPermission | 'unsupported'>('default');
  useEffect(() => setPerm(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission), []);

  const levels: [Level, string][] = [['all', t('sounds.lvlAll')], ['mentions', t('sounds.lvlMentions')], ['off', t('sounds.lvlOff')]];
  const dnd = inDnd(s, new Date());

  const sched = (patch: Partial<Sounds['schedule']>) => save({ ...s, schedule: { ...s.schedule, ...patch } });
  const dndActive = !!s.dndUntil && (s.dndUntil === 'forever' || new Date(s.dndUntil) > new Date());
  const playBtn = (id: string, name: string, e?: boolean) => (
    <button type="button" className="play-btn" aria-pressed={playing === id} aria-label={t(playing === id ? 'sounds.stop' : 'sounds.play', { name })}
      onClick={(ev) => { if (e) ev.preventDefault(); preview(id); }}><Icon name={playing === id ? 'pause' : 'play'} size={14} /></button>
  );

  return (
    <>
      <Group title={t('sounds.default')} hint={t('sounds.selected', { name: toneName(t, tones, s.tone) })}>
        <div className="tone-grid set-pad" role="radiogroup" aria-label={t('sounds.default')}>
          {allTones.map((x) => (
            <label key={x.id} className={`tone-card${s.tone === x.id ? ' on' : ''}`}>
              <input type="radio" name="tone" checked={s.tone === x.id} onChange={() => save({ ...s, tone: x.id })} />
              <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><b className="ellipsis">{x.name}</b>{x.meta && <span className="faint" style={{ fontSize: 12 }}>{x.meta}</span>}</span>
              {playBtn(x.id, x.name, true)}
            </label>
          ))}
        </div>
      </Group>

      <Group title={t('sounds.own')} hint={t('sounds.uploadHint')}>
        <div className="set-pad">
          <div className={`drop-zone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files[0]); }}>
            <b>{t('sounds.upload')}</b>
            <label className="btn small">{t('sounds.choose')}
              <input type="file" accept=".mp3,.m4a,.wav,.ogg,audio/mpeg,audio/mp4,audio/wav,audio/ogg" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
          </div>
          {error && <div className="notice error" role="alert" style={{ marginTop: 10 }}>{t('sounds.uploadError')}</div>}
        </div>
        {tones.map((x) => {
          const used = usesOf(s, x.id);
          return (
            <div key={x.id} className="set-row">
              {playBtn(x.id, x.name)}
              <div className="set-label"><span>{x.name}</span>
                <span className="faint">{x.mime.split('/')[1].toUpperCase()} · {Math.ceil(x.size / 1024)} KB · {t(used.default || used.rules.length ? 'sounds.used' : 'sounds.unused')}</span></div>
              <div className="set-control">
                {s.tone !== x.id && <button type="button" className="btn small" onClick={() => save({ ...s, tone: x.id })}>{t('sounds.asDefault')}</button>}
                <button type="button" className="btn small" style={{ color: 'var(--danger)' }} onClick={() => remove(x)}>{t('sounds.delete')}</button>
              </div>
            </div>
          );
        })}
      </Group>

      <Group title={t('sounds.rules')} hint={Object.keys(s.rules).length ? undefined : t('sounds.noRules')}
        footer={
          <select className="field-input" aria-label={t('sounds.addRule')} value="" onChange={(e) => {
            const [kind, id] = e.target.value.split(':') as ['person' | 'room', string];
            if (id) save({ ...s, rules: { ...s.rules, [id]: { kind } } });
          }}>
            <option value="">{t('sounds.addRule')}</option>
            <optgroup label={t('sounds.people')}>{people.filter((p) => !s.rules[p.id]).map((p) => <option key={p.id} value={`person:${p.id}`}>{p.name}</option>)}</optgroup>
            <optgroup label={t('sounds.rooms')}>{rooms.filter((r) => !s.rules[r.id]).map((r) => <option key={r.id} value={`room:${r.id}`}>{r.name}</option>)}</optgroup>
          </select>
        }>
        {Object.keys(s.rules).length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table className="accounts rules">
              <thead><tr><th>{t('sounds.for')}</th><th>{t('sounds.tone')}</th><th>{t('sounds.messages')}</th><th>{t('sounds.ringThrough')}</th><th /></tr></thead>
              <tbody>
                {Object.entries(s.rules).map(([id, r]) => {
                  const name = nameOf(id);
                  return (
                    <tr key={id}>
                      <td>{name}</td>
                      <td><select aria-label={`${t('sounds.tone')}: ${name}`} value={r.tone ?? ''} onChange={(e) => setRule(id, { tone: e.target.value || undefined })}>
                        <option value="">{t('sounds.std')}</option>
                        {allTones.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select></td>
                      <td><select aria-label={`${t('sounds.messages')}: ${name}`} value={r.messages ?? ''} onChange={(e) => setRule(id, { messages: (e.target.value || undefined) as Level | undefined })}>
                        <option value="">{t('sounds.std')}</option>
                        {levels.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select></td>
                      <td><Switch checked={!!r.ringThrough} label={`${t('sounds.ringThrough')}: ${name}`} onChange={(on) => setRule(id, { ringThrough: on })} /></td>
                      <td><button type="button" className="icon-btn" aria-label={t('sounds.removeRule', { name })} onClick={() => dropRule(id)}><Icon name="x" /></button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Group>

      <Group title={t('sounds.playback')}>
        <Row label={t('sounds.volume')} hint={`${s.volume} %`} htmlFor="volume">
          <input id="volume" type="range" min={0} max={100} value={s.volume} style={{ width: 220, accentColor: 'var(--accent)' }} onChange={(e) => save({ ...s, volume: Number(e.target.value) })} />
        </Row>
        <Row label={t('sounds.messageSound')}>
          <div className="seg" role="group" aria-label={t('sounds.messageSound')} style={{ background: 'var(--raised)' }}>
            {(['tropfen', 'klick', 'none'] as const).map((k) => (
              <button key={k} type="button" aria-pressed={s.messageSound === k} onClick={() => { save({ ...s, messageSound: k }); playMessageSound(k); }}>{t(`msgsound.${k}`)}</button>
            ))}
          </div>
        </Row>
      </Group>

      <Group title={t('sounds.dnd')} hint={dnd ? `☾ ${t('dnd.on')}` : undefined}>
        <Row label={t('sounds.dndNow')}>
          {dndActive
            ? <button type="button" className="pill" onClick={() => setDnd(null)}>{t('dnd.off')}</button>
            : <>
              <button type="button" className="pill" onClick={() => setDnd(new Date(Date.now() + 3_600_000).toISOString())}>{t('dnd.h1')}</button>
              <button type="button" className="pill" onClick={() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); setDnd(d.toISOString()); }}>{t('dnd.tomorrow')}</button>
              <button type="button" className="pill" onClick={() => setDnd('forever')}>{t('dnd.forever')}</button>
            </>}
        </Row>
        <Row label={t('sounds.schedule')} htmlFor="sched"><Switch id="sched" checked={s.schedule.on} onChange={(on) => sched({ on })} /></Row>
        {s.schedule.on && <>
          <Row label={t('sounds.scheduleTime')}>
            <input type="time" aria-label={t('sounds.from')} value={s.schedule.from} onChange={(e) => sched({ from: e.target.value })} />
            <span className="faint">–</span>
            <input type="time" aria-label={t('sounds.to')} value={s.schedule.to} onChange={(e) => sched({ to: e.target.value })} />
          </Row>
          <Row label={t('sounds.weekend')} htmlFor="weekend"><Switch id="weekend" checked={s.schedule.weekend} onChange={(weekend) => sched({ weekend })} /></Row>
        </>}
        <Row label={t('sounds.repeat')} htmlFor="repeat"><Switch id="repeat" checked={s.repeatThrough} onChange={(repeatThrough) => save({ ...s, repeatThrough })} /></Row>
      </Group>

      <Group>
        <Row label={t('sounds.notify')} hint={t('sounds.notifyHint')}>
          {perm === 'granted' ? <span className="muted">{t('sounds.notifyOn')}</span>
            : perm === 'denied' ? <span className="muted">{t('sounds.notifyBlocked')}</span>
            : perm === 'default' && <button type="button" className="btn small" onClick={() => Notification.requestPermission().then(setPerm)}>{t('sounds.notifyAllow')}</button>}
        </Row>
      </Group>
    </>
  );
}
