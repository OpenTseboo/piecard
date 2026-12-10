'use client';
import { isE2EESupported, type Room } from 'livekit-client';
import { useEffect, useState } from 'react';
import { desktop, inDesktop } from '@/lib/desktop';
import { useT } from './I18n';

// Chosen microphone and speaker, per device (localStorage: the desktop call window shares it), id plus name: browsers
// hand out new ids per page (Chrome without stored permission, Safari always), so a stale id is found again by its name.
// Browser: MediaDeviceInfo; Linux app, whose native call does the audio (call.rs): libwebrtc devices. None = system default.
type Dev = { id: string; name: string };
type Kind = 'input' | 'output';
type Choice = Partial<Record<Kind, Dev>>;
const KEY = 'pc.audio';
const saved = (): Choice => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } };
export const nativeAudio = () => inDesktop() && !isE2EESupported();

async function devices(ask = false): Promise<Record<Kind, Dev[]>> {
  if (nativeAudio()) return await desktop('call_devices') as Record<Kind, Dev[]> | null ?? { input: [], output: [] };
  // Names (labels) only after microphone permission.
  if (ask) await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => s.getTracks().forEach((x) => x.stop())).catch(() => {});
  const all = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
  const of = (k: MediaDeviceKind) => all.filter((d) => d.kind === k && d.deviceId && d.deviceId !== 'default').map((d) => ({ id: d.deviceId, name: d.label }));
  return { input: of('audioinput'), output: of('audiooutput') };
}
const find = (list: Dev[], d?: Dev) => d && (list.find((x) => x.id === d.id) ?? list.find((x) => x.name && x.name === d.name))?.id;

/** The saved devices as ids valid now (gone ones dropped), for joining a call. */
export async function currentAudio(): Promise<Partial<Record<Kind, string>>> {
  const c = saved();
  if (!c.input && !c.output) return {};
  const l = await devices();
  return { input: find(l.input, c.input), output: find(l.output, c.output) };
}

/** Before the microphone is on: the saved devices for this room (input false: the guest page picked one already). */
export async function applyAudio(room: Room, input = true) {
  const a = await currentAudio();
  if (input && a.input) await room.switchActiveDevice('audioinput', a.input).catch(() => {});
  if (a.output) await room.switchActiveDevice('audiooutput', a.output).catch(() => {});
}

/** Microphone and speaker. In a call (room, or the native call) the switch is live; it is also the default for the next call. */
export function AudioDevices({ room }: { room?: Room | null }) {
  const t = useT();
  const [list, setList] = useState<Record<Kind, Dev[]>>({ input: [], output: [] });
  const [pick, setPick] = useState<Choice>({});
  const load = async (ask = false) => setList(await devices(ask));
  useEffect(() => { setPick(saved()); load(); }, []);

  const change = (k: Kind, id: string) => {
    const next = { ...saved(), [k]: list[k].find((d) => d.id === id) };
    localStorage.setItem(KEY, JSON.stringify(next));
    setPick(next);
    if (nativeAudio()) { if (id) desktop('call_device', { [k]: id }); }
    else room?.switchActiveDevice(k === 'input' ? 'audioinput' : 'audiooutput', id || 'default').catch(() => {});
  };
  const unnamed = list.input.some((d) => !d.name);

  return (
    <>
      {([['input', 'call.micDevice'], ['output', 'call.speakerDevice']] as const).map(([k, label]) => list[k].length > 0 && (
        <label key={k} className="field">{t(label)}
          <select value={find(list[k], pick[k]) ?? ''} onChange={(e) => change(k, e.target.value)}>
            <option value="">{t('audio.default')}</option>
            {list[k].map((d, i) => <option key={d.id} value={d.id}>{d.name || `${t(label)} ${i + 1}`}</option>)}
          </select>
        </label>
      ))}
      {unnamed && <button type="button" className="btn" onClick={() => load(true)}>{t('audio.allow')}</button>}
    </>
  );
}
