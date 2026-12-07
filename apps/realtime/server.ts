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

const http = createServer((_req, res) => res.end('ok'));
const wss = new WebSocketServer({ server: http });

wss.on('connection', (ws, req) => {
  const claims = verify(new URL(req.url ?? '/', 'http://x').searchParams.get('token') ?? '', secret);
  if (!claims) return ws.close(4401, 'unauthorized');
  const key = `${claims.w}:${claims.u}`;
  if (!sockets.has(key)) sockets.set(key, new Set());
  sockets.get(key)!.add(ws);
  alive.add(ws);
  ws.on('pong', () => alive.add(ws));
  ws.on('close', () => {
    sockets.get(key)?.delete(ws);
    if (!sockets.get(key)?.size) sockets.delete(key);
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
