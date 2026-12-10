'use client';
import { isE2EESupported, type Room } from 'livekit-client';
import { useEffect, useState } from 'react';
import { desktop, inDesktop } from '@/lib/desktop';
import { useT } from './I18n';

// Chosen microphone, speaker and camera, per device (localStorage: the desktop call window shares it), id plus name:
// browsers hand out new ids per page (Chrome without stored permission, Safari always), so a stale id is found again
// by its name. Browser: MediaDeviceInfo; Linux app, whose native call does the media (call.rs): libwebrtc audio
// devices and V4L2 cameras (id = /dev/video path). None = system default (the first camera).
type Dev = { id: string; name: string };
type Kind = 'input' | 'output' | 'camera';
type Choice = Partial<Record<Kind, Dev>>;
const KEY = 'pc.audio'; // the name from before cameras; kept so nobody loses their choice
const saved = (): Choice => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } };
const none = (): Record<Kind, Dev[]> => ({ input: [], output: [], camera: [] });
export const nativeMedia = () => inDesktop() && !isE2EESupported();
const MEDIA: Record<Kind, MediaDeviceKind> = { input: 'audioinput', output: 'audiooutput', camera: 'videoinput' };

async function devices(ask = false): Promise<Record<Kind, Dev[]>> {
  if (nativeMedia()) return { ...none(), ...await desktop('call_devices') as Partial<Record<Kind, Dev[]>> | null };
  // Names (labels) only after permission, asked per kind: no camera must not cost the microphone names.
  if (ask) for (const c of [{ audio: true }, { video: true }]) {
    await navigator.mediaDevices.getUserMedia(c).then((s) => s.getTracks().forEach((x) => x.stop())).catch(() => {});
  }
  const all = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
  const of = (k: Kind) => all.filter((d) => d.kind === MEDIA[k] && d.deviceId && d.deviceId !== 'default').map((d) => ({ id: d.deviceId, name: d.label }));
  return { input: of('input'), output: of('output'), camera: of('camera') };
}
const find = (list: Dev[], d?: Dev) => d && (list.find((x) => x.id === d.id) ?? list.find((x) => x.name && x.name === d.name))?.id;

/** The saved devices as ids valid now (gone ones dropped), for joining a call or turning the camera on. */
export async function currentDevices(): Promise<Partial<Record<Kind, string>>> {
  const c = saved();
  if (!c.input && !c.output && !c.camera) return {};
  const l = await devices();
  return { input: find(l.input, c.input), output: find(l.output, c.output), camera: find(l.camera, c.camera) };
}

/** Before microphone and camera are on: the saved devices for this room (skip: what the guest page picked already). */
export async function applyDevices(room: Room, skip: { audio?: string; video?: string } = {}) {
  const a = await currentDevices();
  if (!skip.audio && a.input) await room.switchActiveDevice('audioinput', a.input).catch(() => {});
  if (a.output) await room.switchActiveDevice('audiooutput', a.output).catch(() => {});
  if (!skip.video && a.camera) await room.switchActiveDevice('videoinput', a.camera).catch(() => {});
}

/** Microphone, speaker and camera. In a call (room, or the native call) the switch is live; it is also the default for the next call. */
export function Devices({ room, camera = true }: { room?: Room | null; camera?: boolean }) {
  const t = useT();
  const [list, setList] = useState(none);
  const [pick, setPick] = useState<Choice>({});
  const load = async (ask = false) => setList(await devices(ask));
  useEffect(() => { setPick(saved()); load(); }, []);

  const change = (k: Kind, id: string) => {
    const next = { ...saved(), [k]: list[k].find((d) => d.id === id) };
    localStorage.setItem(KEY, JSON.stringify(next));
    setPick(next);
    if (nativeMedia()) { if (id || k === 'camera') desktop('call_device', { [k]: id }); } // camera '': the first one
    else if (id || k !== 'camera') room?.switchActiveDevice(MEDIA[k], id || 'default').catch(() => {});
  };
  const kinds = ([['input', 'call.micDevice'], ['output', 'call.speakerDevice'], ['camera', 'call.camDevice']] as const)
    .filter(([k]) => camera || k !== 'camera');
  const unnamed = kinds.some(([k]) => k !== 'output' && list[k].some((d) => !d.name));

  return (
    <>
      {kinds.map(([k, label]) => list[k].length > 0 && (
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
