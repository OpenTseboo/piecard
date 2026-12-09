import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { ami } from './ami.ts';

test('parses event list', async () => {
  const got: string[] = [];
  const server = createServer((s) => {
    s.setEncoding('utf8');
    s.write('Asterisk Call Manager/9.0.0\r\n');
    s.on('data', (d: string) => {
      got.push(d);
      if (d.includes('Action: Login')) s.write('Response: Success\r\nActionID: login\r\nMessage: Authentication accepted\r\n\r\n');
      if (d.includes('Action: PJSIPShowRegistrationsOutbound')) s.write([
        'Response: Success\r\nActionID: pc\r\nEventList: start\r\nMessage: Following are Events for each Outbound registration\r\n\r\n',
        'Event: FullyBooted\r\nStatus: Fully Booted\r\n\r\n', // unrelated event, skipped
        'Event: OutboundRegistrationDetail\r\nActionID: pc\r\nObjectName: a1-reg\r\nStatus: Registered\r\n\r\n',
        'Event: OutboundRegistrationDetail\r\nActionID: pc\r\nObjectName: a2-reg\r\nStatus: Rejected\r\n\r\n',
        'Event: OutboundRegistrationDetailComplete\r\nActionID: pc\r\nEventList: Complete\r\nListItems: 2\r\n\r\n',
      ].join(''));
      if (d.includes('Action: Logoff')) s.end('Response: Goodbye\r\n\r\n');
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  Object.assign(process.env, { AMI_HOST: '127.0.0.1', AMI_PORT: String((server.address() as { port: number }).port), AMI_USER: 'piecard', AMI_PASSWORD: 'pw' });
  try {
    const out = await ami({ Action: 'PJSIPShowRegistrationsOutbound' });
    assert.deepEqual(out.filter((m) => m.Event === 'OutboundRegistrationDetail').map((m) => [m.ObjectName, m.Status]),
      [['a1-reg', 'Registered'], ['a2-reg', 'Rejected']]);
    assert.equal(out.at(-1)!.EventList, 'Complete');
    assert.match(got.join(''), /Username: piecard\r\nSecret: pw\r\n/);
  } finally {
    server.close();
  }
});

test('without AMI_HOST the phone is disabled', async () => {
  delete process.env.AMI_HOST;
  await assert.rejects(ami({ Action: 'Ping' }), /phone disabled/);
});

test('rejects line breaks in actions', async () => {
  let got = '';
  const server = createServer((s) => { s.setEncoding('utf8'); s.on('data', (d: string) => { got += d; }); }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  Object.assign(process.env, { AMI_HOST: '127.0.0.1', AMI_PORT: String((server.address() as { port: number }).port) });
  try {
    await assert.rejects(ami({ Action: 'Ping', X: 'a\r\nAction: Command' }), /line break/);
    assert.equal(got, '');
  } finally {
    server.close();
  }
});
