// Asterisk Manager Interface: one short connection per action (Login, action, Logoff). Asterisk is only in the
// internal Docker network. Without AMI_HOST the phone is off.
import { connect, type Socket } from 'node:net';

type Msg = Record<string, string>;

// AMI messages are "Key: Value" lines ending in an empty line. Repeated keys (Command output) are joined with \n.
async function* messages(sock: Socket): AsyncGenerator<Msg> {
  let buf = '';
  for await (const chunk of sock) {
    buf += chunk;
    for (let i; (i = buf.indexOf('\r\n\r\n')) >= 0; buf = buf.slice(i + 4)) {
      const m: Msg = {};
      for (const line of buf.slice(0, i).split('\r\n')) {
        const c = line.indexOf(': ');
        if (c > 0) { const k = line.slice(0, c), v = line.slice(c + 2); m[k] = k in m ? `${m[k]}\n${v}` : v; }
      }
      yield m;
    }
  }
}

export async function ami(action: Msg): Promise<Msg[]> {
  const host = process.env.AMI_HOST;
  if (!host) throw new Error('phone disabled');
  // A line break in a key or value would inject a second action: refuse before connecting.
  if (Object.entries(action).flat().some((v) => /[\r\n]/.test(v))) throw new Error('ami: line break in action');
  const sock = connect(Number(process.env.AMI_PORT ?? 5038), host).setEncoding('utf8');
  sock.setTimeout(10_000, () => sock.destroy(new Error('ami timeout')));
  const send = (a: Msg) => sock.write(Object.entries(a).map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n');
  const it = messages(sock);
  // Replies to one action (by ActionID): a single Response, or a list from "EventList: start" to "EventList: Complete".
  async function reply(id: string) {
    const out: Msg[] = [];
    for (;;) {
      const { value: m, done } = await it.next();
      if (done) throw new Error('ami closed');
      if (m.ActionID !== id) continue;
      if (m.Response === 'Error') throw new Error(`ami: ${m.Message ?? 'error'}`);
      out.push(m);
      if (m.EventList === 'Complete' || (m.Response && m.EventList !== 'start')) return out;
    }
  }
  try {
    send({ Action: 'Login', Username: process.env.AMI_USER ?? 'piecard', Secret: process.env.AMI_PASSWORD ?? '', Events: 'off', ActionID: 'login' });
    await reply('login');
    send({ ...action, ActionID: 'pc' });
    const out = await reply('pc');
    send({ Action: 'Logoff' });
    return out;
  } finally {
    sock.end();
  }
}
