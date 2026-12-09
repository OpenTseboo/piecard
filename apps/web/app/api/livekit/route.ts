// LiveKit webhook: keeps call.participants in sync and ends calls when the room closes.
// Signed with the API secret; the room name carries the workspace (lib/calls.ts roomName).
import { WebhookReceiver } from 'livekit-server-sdk';
import { parseRoom, syncCall } from '@/lib/calls';
import { syncPhone } from '@/lib/phone-calls';

const receiver = () => new WebhookReceiver(process.env.LIVEKIT_API_KEY!, process.env.LIVEKIT_API_SECRET!);

export async function POST(req: Request) {
  let ev;
  try { ev = await receiver().receive(await req.text(), req.headers.get('authorization') ?? undefined); }
  catch { return new Response(null, { status: 401 }); }
  const room = ev.room && parseRoom(ev.room.name);
  if (!room) return new Response(null, { status: 204 });
  if (ev.event === 'participant_joined' || ev.event === 'participant_left' || ev.event === 'room_finished')
  {
    const who = ev.participant?.identity;
    // Phone rooms share the room-name scheme: only when it is no phone call it is a normal call.
    if (ev.event === 'participant_joined' || !(await syncPhone(room.workspaceId, room.id, ev.event, who))) await syncCall(room.workspaceId, room.id, ev.event, who);
  }
  return new Response(null, { status: 204 });
}
