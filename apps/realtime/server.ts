import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { createClient } from 'redis';
import { verify } from './token.ts';

// Fan-out only: web writes to Postgres, publishes {workspaceId, userIds, event} to Redis,
// this service pushes the event to every open socket of those users. No DB access here.
const secret = process.env.REALTIME_SECRET;
if (!secret) throw new Error('REALTIME_SECRET missing');

const sockets = new Map<string, Set<WebSocket>>();
const alive = new WeakSet<WebSocket>();
const dnd = new WeakSet<WebSocket>(); // set by the client: {type:'dnd', on}
const hidden = new WeakSet<WebSocket>(); // "appear offline": ?offline=1 on connect, then {type:'offline', on}
const guests = new WeakSet<WebSocket>(); // guests get no presence of others

// Presence: online while a socket is open, dnd if any socket says so, offline if any socket hides. Memory only.
type State = 'online' | 'dnd' | 'offline';
const stateOf = (key: string): State => {
  const set = sockets.get(key);
  return !set?.size || [...set].some((s) => hidden.has(s)) ? 'offline' : [...set].some((s) => dnd.has(s)) ? 'dnd' : 'online';
};
// ponytail: scans all socket keys per change; per-workspace index if a server holds many workspaces
function workspaceKeys(w: string) { return [...sockets.keys()].filter((k) => k.startsWith(`${w}:`)); }
function broadcast(w: string, states: Record<string, State>) {
  const data = JSON.stringify({ type: 'presence', states });
  for (const k of workspaceKeys(w)) for (const s of sockets.get(k)!) if (!guests.has(s)) s.send(data);
}

const http = createServer((_req, res) => res.end('ok'));
const wss = new WebSocketServer({ server: http });

wss.on('connection', (ws, req) => {
  const q = new URL(req.url ?? '/', 'http://x').searchParams;
  const claims = verify(q.get('token') ?? '', secret);
  if (!claims) return ws.close(4401, 'unauthorized');
  const key = `${claims.w}:${claims.u}`;
  const before = stateOf(key);
  if (q.get('offline') === '1') hidden.add(ws); // before joining, so others never see a flash of "online"
  if (!sockets.has(key)) sockets.set(key, new Set());
  sockets.get(key)!.add(ws);
  alive.add(ws);
  if (claims.g) guests.add(ws);
  else ws.send(JSON.stringify({ type: 'presence', states: Object.fromEntries(workspaceKeys(claims.w).map((k) => [k.slice(claims.w.length + 1), stateOf(k)])) }));
  const changed = (prev: State) => { const now = stateOf(key); if (now !== prev) broadcast(claims.w, { [claims.u]: now }); };
  changed(before);
  ws.on('pong', () => alive.add(ws));
  ws.on('message', (raw) => {
    let m: { type?: string; on?: boolean };
    try { m = JSON.parse(String(raw)); } catch { return; }
    const flag = m.type === 'dnd' ? dnd : m.type === 'offline' ? hidden : null;
    if (!flag) return;
    const prev = stateOf(key);
    if (m.on) flag.add(ws); else flag.delete(ws);
    changed(prev);
  });
  ws.on('close', () => {
    const prev = stateOf(key);
    sockets.get(key)?.delete(ws);
    if (!sockets.get(key)?.size) sockets.delete(key);
    changed(prev);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!alive.has(ws)) { ws.terminate(); continue; }
    alive.delete(ws);
    ws.ping();
  }
}, 30_000);

const sub = createClient({ url: process.env.REDIS_URL });
await sub.connect();
await sub.subscribe('piecard:events', (raw) => {
  const { workspaceId, userIds, event } = JSON.parse(raw) as { workspaceId: string; userIds: string[]; event: { type: string } };
  const data = JSON.stringify(event);
  for (const u of userIds) {
    for (const ws of sockets.get(`${workspaceId}:${u}`) ?? []) {
      if (event.type === 'logout') ws.close(4401, 'logout');
      else ws.send(data);
    }
  }
});

const port = Number(process.env.REALTIME_PORT ?? 3001);
http.listen(port, () => console.log(`realtime on :${port}`));
