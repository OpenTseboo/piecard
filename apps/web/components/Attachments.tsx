'use client';
// Uploads (composer), voice recording and attachment rendering. Server side: app/api/upload, app/api/files/[id], lib/files.ts.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AttachmentDto } from '@/lib/redis';
import { useLocale, useT } from './I18n';
import { Icon } from './ui';

export type Upload = { localId: string; name: string; id?: string; progress: number; error?: boolean; size: number; waiting?: boolean };
type Voice = { durationMs: number; waveform: number[] };

const MAX_SIZE = 100 * 1024 * 1024;
const MAX_REC_MS = 10 * 60_000;
const fileUrl = (id: string) => `/api/files/${id}`;
const duration = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// Uploads for one conversation. ids: finished uploads, sent along with the message. busy: something still uploading.
export function useUploads(conversationId: string) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const live = useRef(new Map<string, XMLHttpRequest | null>()); // localId → running request; missing = removed

  const api = useMemo(() => {
    const patch = (localId: string, p: Partial<Upload>) => setUploads((us) => us.map((u) => (u.localId === localId ? { ...u, ...p } : u)));
    const start = (localId: string, file: File, voice?: Voice) => {
      if (!live.current.has(localId)) return;
      // Offline: wait for the connection, then upload.
      if (!navigator.onLine) {
        patch(localId, { waiting: true });
        addEventListener('online', () => start(localId, file, voice), { once: true });
        return;
      }
      const q = new URLSearchParams({ c: conversationId, name: file.name });
      if (voice) { q.set('duration', String(Math.round(voice.durationMs))); q.set('waveform', voice.waveform.map((v) => v.toFixed(2)).join(',')); }
      const xhr = new XMLHttpRequest();
      live.current.set(localId, xhr);
      xhr.open('POST', `/api/upload?${q}`);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.onprogress = (e) => e.lengthComputable && patch(localId, { progress: e.loaded / e.total });
      xhr.onload = () => {
        if (xhr.status === 200) patch(localId, { id: JSON.parse(xhr.responseText).id, progress: 1 });
        else patch(localId, { error: true });
      };
      xhr.onerror = () => (navigator.onLine ? patch(localId, { error: true }) : start(localId, file, voice));
      patch(localId, { waiting: false, error: false });
      xhr.send(file);
    };
    const abortAll = () => { for (const x of live.current.values()) x?.abort(); live.current.clear(); };
    return {
      add(files: File[], voice?: Voice) {
        const fresh = files.map((f) => ({ localId: crypto.randomUUID(), name: f.name, size: f.size, progress: 0, error: f.size > MAX_SIZE }));
        setUploads((us) => [...us, ...fresh]);
        fresh.forEach((u, i) => {
          if (u.error) return;
          live.current.set(u.localId, null);
          start(u.localId, files[i], voice);
        });
      },
      // ponytail: the server copy of a removed upload stays as an unbound row; cleanup job if storage matters.
      remove(localId: string) {
        live.current.get(localId)?.abort();
        live.current.delete(localId);
        setUploads((us) => us.filter((u) => u.localId !== localId));
      },
      clear() { abortAll(); setUploads([]); },
      abortAll,
    };
  }, [conversationId]);

  // Switching conversations drops pending uploads.
  useEffect(() => () => { api.abortAll(); setUploads([]); }, [api]);

  const ids = uploads.flatMap((u) => (u.id ? [u.id] : []));
  return { uploads, add: api.add, remove: api.remove, clear: api.clear, ids, busy: uploads.some((u) => !u.id && !u.error) };
}

export function UploadChips({ uploads, remove }: { uploads: Upload[]; remove: (localId: string) => void }) {
  const t = useT();
  if (!uploads.length) return null;
  return (
    <ul className="upload-chips">
      {uploads.map((u) => (
        <li key={u.localId} className={`upload-chip${u.error ? ' error' : ''}`}>
          <Icon name="file" size={14} />
          <span className="upload-name">{u.name}</span>
          {u.error ? <span className="upload-state">{t(u.size > MAX_SIZE ? 'att.tooLarge' : 'att.failed')}</span>
            : u.waiting ? <span className="upload-state">{t('att.waiting')}</span>
            : !u.id && <progress max={1} value={u.progress} aria-label={u.name} />}
          <button type="button" className="icon-btn" aria-label={t('att.remove', { name: u.name })} onClick={() => remove(u.localId)}><Icon name="x" size={14} /></button>
        </li>
      ))}
    </ul>
  );
}

export function AttachButton({ onFiles }: { onFiles: (files: File[]) => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="icon-btn" aria-label={t('att.attach')} title={t('att.attach')} onClick={() => input.current?.click()}><Icon name="clip" size={18} /></button>
      <input ref={input} type="file" multiple hidden onChange={(e) => { onFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
    </>
  );
}

// ~n peak values 0..1 and the real duration, from the recorded blob.
async function analyse(blob: Blob, n = 48): Promise<Voice | null> {
  const ctx = new AudioContext();
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const d = buf.getChannelData(0);
    const step = Math.max(1, Math.floor(d.length / n));
    const peaks = Array.from({ length: n }, (_, i) => {
      let m = 0;
      for (let j = i * step, e = Math.min(d.length, j + step); j < e; j++) m = Math.max(m, Math.abs(d[j]));
      return m;
    });
    const max = Math.max(...peaks) || 1;
    return { durationMs: Math.round(buf.duration * 1000), waveform: peaks.map((v) => +(v / max).toFixed(2)) };
  } catch {
    return null;
  } finally {
    void ctx.close();
  }
}

// Tap toggles recording; holding (>300 ms) records until release.
export function VoiceButton({ onRecorded }: { onRecorded: (file: File, voice: Voice) => void }) {
  const t = useT();
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [denied, setDenied] = useState(false);
  const rec = useRef<MediaRecorder | null>(null);
  const pressAt = useRef(0);
  const cancelled = useRef(false);

  useEffect(() => {
    if (since === null) return;
    const tick = setInterval(() => setNow(Date.now()), 250);
    const limit = setTimeout(() => rec.current?.stop(), MAX_REC_MS);
    return () => { clearInterval(tick); clearTimeout(limit); };
  }, [since]);
  useEffect(() => () => { cancelled.current = true; rec.current?.stop(); }, []);

  async function begin() {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setDenied(true);
      return;
    }
    setDenied(false);
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/mp4';
    const r = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    const started = Date.now();
    cancelled.current = false;
    r.ondataavailable = (e) => chunks.push(e.data);
    r.onstop = async () => {
      stream.getTracks().forEach((tr) => tr.stop());
      rec.current = null;
      setSince(null);
      if (cancelled.current) return;
      const type = (r.mimeType || mimeType).split(';')[0];
      const blob = new Blob(chunks, { type });
      const meta = (await analyse(blob)) ?? { durationMs: Date.now() - started, waveform: [] };
      onRecorded(new File([blob], `${t('att.voice')}.${type === 'audio/mp4' ? 'm4a' : 'webm'}`, { type }), meta);
    };
    r.start(1000);
    rec.current = r;
    setSince(started);
    setNow(started);
  }
  const stop = (discard = false) => { cancelled.current = discard; rec.current?.stop(); };
  const recording = since !== null;

  return (
    <span className="voice-rec">
      {recording && (
        <>
          <button type="button" className="icon-btn" aria-label={t('att.cancel')} onClick={() => stop(true)}><Icon name="x" size={16} /></button>
          <span className="voice-rec-time" role="timer"><span className="voice-rec-dot" aria-hidden="true" />{duration(now - since)}</span>
        </>
      )}
      {denied && <span className="voice-rec-time" role="alert">{t('att.micDenied')}</span>}
      <button
        type="button"
        className={`icon-btn${recording ? ' recording' : ''}`}
        aria-label={t(recording ? 'att.stop' : 'att.record')}
        aria-pressed={recording}
        onPointerDown={(e) => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          if (rec.current) { stop(); return; }
          pressAt.current = Date.now();
          void begin();
        }}
        onPointerUp={() => {
          // Held long enough with a running recorder: hold-to-talk, release sends.
          if (pressAt.current && rec.current?.state === 'recording' && Date.now() - pressAt.current > 300) stop();
          pressAt.current = 0;
        }}
        onClick={(e) => { if (e.detail === 0) { if (rec.current) stop(); else void begin(); } }} // keyboard
        onContextMenu={(e) => e.preventDefault()}
      >
        <Icon name="mic" size={18} />
      </button>
    </span>
  );
}

const typeLabel = (a: AttachmentDto, fallback: string) =>
  a.mime === 'application/pdf' ? 'PDF' : (/\.([a-z0-9]{1,6})$/i.exec(a.name)?.[1].toUpperCase() ?? fallback);

function sizeLabel(bytes: number, locale: string) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} MB`;
}

function FileCard({ a }: { a: AttachmentDto }) {
  const t = useT();
  const locale = useLocale();
  const [preview, setPreview] = useState(false);
  const pdf = a.mime === 'application/pdf';
  return (
    <div className="att-file">
      <div className="att-file-row">
        <span className="att-file-icon"><Icon name="file" size={18} /></span>
        <div className="grow">
          <a className="att-file-name" href={fileUrl(a.id)} target={pdf ? '_blank' : undefined} rel="noopener" download={pdf ? undefined : a.name}>{a.name}</a>
          <div className="att-file-meta">{typeLabel(a, t('att.file'))} · {sizeLabel(a.size, locale)}</div>
        </div>
        {pdf && <button type="button" className="btn small" aria-expanded={preview} onClick={() => setPreview(!preview)}>{t('att.preview')}</button>}
        <a className="icon-btn" href={fileUrl(a.id)} download={a.name} aria-label={`${t('att.download')}: ${a.name}`}><Icon name="download" size={16} /></a>
      </div>
      {preview && <iframe className="att-pdf" src={fileUrl(a.id)} title={a.name} />}
    </div>
  );
}

const SPEEDS = [1, 1.5, 2];

function VoicePlayer({ a }: { a: AttachmentDto }) {
  const t = useT();
  const locale = useLocale();
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [rate, setRate] = useState(1);
  const [open, setOpen] = useState(false);
  const total = a.durationMs ?? 0; // MediaRecorder webm has no duration header, so the stored value drives progress
  const wave = a.waveform?.length ? a.waveform : Array<number>(48).fill(0.3);
  const done = total ? Math.min(1, pos / total) : 0;
  const speed = `${rate.toLocaleString(locale)}×`;

  return (
    <div className="voice">
      <div className="voice-row">
        <button type="button" className="voice-play" aria-label={t(playing ? 'att.pause' : 'att.play')}
          onClick={() => (playing ? audio.current?.pause() : void audio.current?.play())}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            {playing ? <path d="M7 5h4v14H7zM13 5h4v14h-4z" /> : <path d="M8 5v14l11-7z" />}
          </svg>
        </button>
        <span className="voice-wave" aria-hidden="true" onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          if (audio.current && total) audio.current.currentTime = ((e.clientX - r.left) / r.width) * (total / 1000);
        }}>
          {wave.map((v, i) => <span key={i} className={(i + 0.5) / wave.length <= done ? 'on' : undefined} style={{ height: `${Math.max(15, v * 100)}%` }} />)}
        </span>
        <span className="voice-time">{duration(playing || pos ? pos : total)}</span>
        <button type="button" className="voice-speed" aria-label={`${t('att.speed')} ${speed}`}
          onClick={() => {
            const next = SPEEDS[(SPEEDS.indexOf(rate) + 1) % SPEEDS.length];
            setRate(next);
            if (audio.current) audio.current.playbackRate = next;
          }}>{speed}</button>
      </div>
      {a.transcript === null ? <div className="voice-transcript faint">{t('att.transcriptPending')}</div>
        : a.transcript && (
          <div className={`voice-transcript${open ? ' open' : ''}`}>
            <span className="voice-transcript-text">„{a.transcript}“</span>
            <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>{t('att.transcript')}</button>
          </div>
        )}
      <audio ref={audio} src={fileUrl(a.id)} preload="none"
        onPlay={(e) => { e.currentTarget.playbackRate = rate; setPlaying(true); }}
        onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setPos(0); }}
        onTimeUpdate={(e) => setPos(e.currentTarget.currentTime * 1000)} />
    </div>
  );
}

export function AttachmentList({ items }: { items: AttachmentDto[] }) {
  if (!items.length) return null;
  return (
    <div className="att-list">
      {items.map((a) =>
        a.kind === 'image' ? (
          <a key={a.id} className="att-image" href={fileUrl(a.id)} target="_blank" rel="noopener"><img src={fileUrl(a.id)} alt={a.name} loading="lazy" /></a>
        ) : a.kind === 'voice' ? <VoicePlayer key={a.id} a={a} /> : <FileCard key={a.id} a={a} />,
      )}
    </div>
  );
}

// Inside a quote: thumbnail for images, "Voice message · 0:24" for audio, file name otherwise.
export function QuoteAttachment({ a }: { a: AttachmentDto }) {
  const t = useT();
  if (a.kind === 'image') return <img className="quote-thumb" src={fileUrl(a.id)} alt={a.name} />;
  return <span className="quote-att">{a.kind === 'voice' ? `${t('att.voice')} · ${duration(a.durationMs ?? 0)}` : a.name}</span>;
}
