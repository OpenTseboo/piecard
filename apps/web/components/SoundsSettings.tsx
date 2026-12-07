'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { deleteRingtone, saveSounds, setDnd } from '@/app/(app)/sounds';
import { BUILTIN, inDnd, usesOf, type Level, type Rule, type Sounds } from '@/lib/sounds';
import { useT } from './I18n';
import { toneName } from './Sounds';
import { playMessageSound, playTone } from './tones';
import { Icon } from './ui';

type Tone = { id: string; name: string; mime: string; size: number };
type Named = { id: string; name: string };
const META = { nordlicht: 'tone.metaNordlicht', glas: 'tone.metaGlas', puls: 'tone.metaPuls', welle: 'tone.metaWelle', retro: 'tone.metaRetro' } as const;
const EXT: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg' };

// Settings › Sounds & ringtones. Every change saves right away (debounced) and syncs to my other devices.
export function SoundsSettings({ initial, tones, people, rooms }: { initial: Sounds; tones: Tone[]; people: Named[]; rooms: Named[] }) {
  const t = useT();
  const router = useRouter();
  const [s, setS] = useState(initial);
  useEffect(() => setS(initial), [initial]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const save = (next: Sounds) => { setS(next); clearTimeout(timer.current); timer.current = setTimeout(() => saveSounds(next), 300); };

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

  return (
    <div className="stack" style={{ gap: 28 }}>
      <section className="stack" aria-labelledby="h-default">
        <div className="row"><h2 id="h-default" className="grow" style={{ margin: 0, fontSize: 16 }}>{t('sounds.default')}</h2>
          <span className="faint" style={{ fontSize: 13 }}>{t('sounds.selected', { name: toneName(t, tones, s.tone) })}</span></div>
        <div className="tone-grid" role="radiogroup" aria-labelledby="h-default">
          {allTones.map((x) => (
            <label key={x.id} className={`tone-card${s.tone === x.id ? ' on' : ''}`}>
              <input type="radio" name="tone" checked={s.tone === x.id} onChange={() => save({ ...s, tone: x.id })} />
              <span className="grow stack" style={{ gap: 0, minWidth: 0 }}><b className="ellipsis">{x.name}</b>{x.meta && <span className="faint" style={{ fontSize: 12 }}>{x.meta}</span>}</span>
              <button type="button" className="play-btn" aria-pressed={playing === x.id} aria-label={t(playing === x.id ? 'sounds.stop' : 'sounds.play', { name: x.name })}
                onClick={(e) => { e.preventDefault(); preview(x.id); }}><Icon name={playing === x.id ? 'pause' : 'play'} size={14} /></button>
            </label>
          ))}
        </div>
      </section>

      <section className="stack" aria-labelledby="h-own">
        <h2 id="h-own" style={{ margin: 0, fontSize: 16 }}>{t('sounds.own')}</h2>
        <div className={`drop-zone${over ? ' over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files[0]); }}>
          <b>{t('sounds.upload')}</b>
          <span className="faint" style={{ fontSize: 13 }}>{t('sounds.uploadHint')}</span>
          <label className="btn small">{t('sounds.choose')}
            <input type="file" accept=".mp3,.m4a,.wav,.ogg,audio/mpeg,audio/mp4,audio/wav,audio/ogg" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        </div>
        {error && <div className="notice error" role="alert">{t('sounds.uploadError')}</div>}
        {tones.map((x) => {
          const used = usesOf(s, x.id);
          return (
            <div key={x.id} className="card row" style={{ flexDirection: 'row', alignItems: 'center' }}>
              <button type="button" className="play-btn" aria-pressed={playing === x.id} aria-label={t(playing === x.id ? 'sounds.stop' : 'sounds.play', { name: x.name })}
                onClick={() => preview(x.id)}><Icon name={playing === x.id ? 'pause' : 'play'} size={14} /></button>
              <span className="grow stack" style={{ gap: 0 }}><b>{x.name}</b>
                <span className="faint" style={{ fontSize: 12 }}>{x.mime.split('/')[1].toUpperCase()} · {Math.ceil(x.size / 1024)} KB · {t(used.default || used.rules.length ? 'sounds.used' : 'sounds.unused')}</span></span>
              {s.tone !== x.id && <button type="button" className="btn small" onClick={() => save({ ...s, tone: x.id })}>{t('sounds.asDefault')}</button>}
              <button type="button" className="btn small" style={{ color: 'var(--danger)' }} onClick={() => remove(x)}>{t('sounds.delete')}</button>
            </div>
          );
        })}
      </section>

      <section className="stack" aria-labelledby="h-rules">
        <div className="row"><h2 id="h-rules" className="grow" style={{ margin: 0, fontSize: 16 }}>{t('sounds.rules')}</h2>
          <select className="field-input" aria-label={t('sounds.addRule')} value="" onChange={(e) => {
            const [kind, id] = e.target.value.split(':') as ['person' | 'room', string];
            if (id) save({ ...s, rules: { ...s.rules, [id]: { kind } } });
          }}>
            <option value="">{t('sounds.addRule')}</option>
            <optgroup label={t('sounds.people')}>{people.filter((p) => !s.rules[p.id]).map((p) => <option key={p.id} value={`person:${p.id}`}>{p.name}</option>)}</optgroup>
            <optgroup label={t('sounds.rooms')}>{rooms.filter((r) => !s.rules[r.id]).map((r) => <option key={r.id} value={`room:${r.id}`}>{r.name}</option>)}</optgroup>
          </select>
        </div>
        {Object.keys(s.rules).length === 0 ? <div className="faint" style={{ fontSize: 13 }}>{t('sounds.noRules')}</div> : (
          <div className="table-wrap" style={{ flex: 'none' }}>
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
                      <td><select aria-label={`${t('sounds.ringThrough')}: ${name}`} value={r.ringThrough ? '1' : ''} onChange={(e) => setRule(id, { ringThrough: !!e.target.value })}>
                        <option value="">{t('common.no')}</option><option value="1">{t('common.yes')}</option>
                      </select></td>
                      <td><button type="button" className="icon-btn" aria-label={t('sounds.removeRule', { name })} onClick={() => dropRule(id)}><Icon name="x" /></button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="stack" aria-labelledby="h-play">
        <h2 id="h-play" style={{ margin: 0, fontSize: 16 }}>{t('sounds.playback')}</h2>
        <label className="field">{t('sounds.volume')} ({s.volume})
          <input type="range" min={0} max={100} value={s.volume} style={{ height: 'auto', padding: 0, accentColor: 'var(--accent)' }} onChange={(e) => save({ ...s, volume: Number(e.target.value) })} />
        </label>
        <div className="stack" style={{ gap: 6 }}>
          <span className="section-label" style={{ padding: 0 }}>{t('sounds.messageSound')}</span>
          <div className="seg" role="group" aria-label={t('sounds.messageSound')} style={{ alignSelf: 'flex-start' }}>
            {(['tropfen', 'klick', 'none'] as const).map((k) => (
              <button key={k} type="button" aria-pressed={s.messageSound === k} onClick={() => { save({ ...s, messageSound: k }); playMessageSound(k); }}>{t(`msgsound.${k}`)}</button>
            ))}
          </div>
        </div>
      </section>

      <section className="stack" aria-labelledby="h-dnd">
        <div className="row"><h2 id="h-dnd" className="grow" style={{ margin: 0, fontSize: 16 }}>{t('sounds.dnd')}</h2>{dnd && <span className="guest-badge">☾ {t('dnd.on')}</span>}</div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {s.dndUntil && new Date(s.dndUntil) > new Date()
            ? <button type="button" className="pill" onClick={() => setDnd(null)}>{t('dnd.off')}</button>
            : <>
              <button type="button" className="pill" onClick={() => setDnd(new Date(Date.now() + 3_600_000).toISOString())}>{t('dnd.h1')}</button>
              <button type="button" className="pill" onClick={() => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); setDnd(d.toISOString()); }}>{t('dnd.tomorrow')}</button>
              <button type="button" className="pill" onClick={() => setDnd('forever')}>{t('dnd.forever')}</button>
            </>}
        </div>
        <label className="check"><input type="checkbox" checked={s.schedule.on} onChange={(e) => save({ ...s, schedule: { ...s.schedule, on: e.target.checked } })} />{t('sounds.schedule')}</label>
        <div className="row" style={{ gap: 12 }}>
          <label className="field">{t('sounds.from')}<input type="time" value={s.schedule.from} disabled={!s.schedule.on} onChange={(e) => save({ ...s, schedule: { ...s.schedule, from: e.target.value } })} /></label>
          <label className="field">{t('sounds.to')}<input type="time" value={s.schedule.to} disabled={!s.schedule.on} onChange={(e) => save({ ...s, schedule: { ...s.schedule, to: e.target.value } })} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={s.schedule.weekend} disabled={!s.schedule.on} onChange={(e) => save({ ...s, schedule: { ...s.schedule, weekend: e.target.checked } })} />{t('sounds.weekend')}</label>
        <label className="check"><input type="checkbox" checked={s.repeatThrough} onChange={(e) => save({ ...s, repeatThrough: e.target.checked })} />{t('sounds.repeat')}</label>
      </section>

      <section className="stack" aria-labelledby="h-notify">
        <h2 id="h-notify" style={{ margin: 0, fontSize: 16 }}>{t('sounds.notify')}</h2>
        <span className="faint" style={{ fontSize: 13 }}>{t('sounds.notifyHint')}</span>
        {perm === 'granted' ? <div className="notice" role="status">{t('sounds.notifyOn')}</div>
          : perm === 'denied' ? <div className="notice">{t('sounds.notifyBlocked')}</div>
          : perm === 'default' && <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => Notification.requestPermission().then(setPerm)}>{t('sounds.notifyAllow')}</button>}
      </section>
    </div>
  );
}
