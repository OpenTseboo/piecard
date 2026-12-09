import { createServer, type Server } from 'node:net';

// Minimal Asterisk Manager Interface: answers every action with Success (echoing ActionID) and records the actions.
export function fakeAmi(port: number): Promise<{ actions: Record<string, string>[]; server: Server }> {
  const actions: Record<string, string>[] = [];
  const server = createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8').on('data', (chunk: string) => {
      buf += chunk;
      for (let i; (i = buf.indexOf('\r\n\r\n')) >= 0; buf = buf.slice(i + 4)) {
        const m = Object.fromEntries(buf.slice(0, i).split('\r\n').map((l) => l.split(/: (.*)/s).slice(0, 2)));
        if (m.Action !== 'Login' && m.Action !== 'Logoff') actions.push(m);
        sock.write(`Response: Success\r\nActionID: ${m.ActionID}\r\nMessage: ok\r\n\r\n`);
      }
    }).on('error', () => {});
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ actions, server })));
}
