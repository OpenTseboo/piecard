// Realtime socket token. A route, not a server action: action ids change with every build, so an open tab could never
// reconnect after a deploy. `build` tells that tab it is stale (Realtime.tsx then reloads).
import { requireUser } from '@/lib/auth';
import { realtimeToken } from '@/lib/redis';

export async function GET() {
  const s = await requireUser();
  return Response.json({ token: await realtimeToken(s.user.id, s.workspace.id, s.user.role === 'guest'), build: process.env.BUILD_TAG },
    { headers: { 'cache-control': 'no-store' } });
}
