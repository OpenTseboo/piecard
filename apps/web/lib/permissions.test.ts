import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAddMembers, canChangeAccount, canModerateCall, canEditRoom, canRead, kindFor, parseAccountsCsv, validateNewConversation } from './permissions.ts';

const member = { wsRole: 'member', roomRole: 'member' } as const;
const roomAdmin = { wsRole: 'member', roomRole: 'admin' } as const;
const wsAdminInRoom = { wsRole: 'admin', roomRole: 'member' } as const;
const wsAdminOutside = { wsRole: 'admin', roomRole: null } as const;

test('conversation types', () => {
  assert.equal(kindFor(1, null), 'dm');
  assert.equal(kindFor(3, ''), 'group_dm');
  assert.equal(kindFor(1, 'Design'), 'group');
  assert.equal(validateNewConversation('dm', 2, null), null);
  assert.equal(validateNewConversation('group_dm', 2, null), 'group_dm_size');
  assert.equal(validateNewConversation('group_dm', 15, null), null);
  assert.equal(validateNewConversation('group_dm', 16, null), 'group_dm_size');
  assert.equal(validateNewConversation('group', 1, ' '), 'name_required');
});

test('workspace admin cannot read rooms they are not in', () => {
  assert.ok(!canRead(wsAdminOutside));
  assert.ok(!canAddMembers('group', wsAdminOutside));
  assert.ok(!canEditRoom('guest_room', wsAdminOutside));
});

test('who adds members', () => {
  assert.ok(canAddMembers('group', member));
  assert.ok(!canAddMembers('guest_room', member));
  assert.ok(canAddMembers('guest_room', roomAdmin));
  assert.ok(canAddMembers('guest_room', wsAdminInRoom));
  assert.ok(!canAddMembers('dm', roomAdmin));
  assert.ok(!canAddMembers('group_dm', wsAdminInRoom));
  assert.ok(!canEditRoom('group', member));
});

test('who moderates a call', () => {
  assert.ok(canModerateCall(member, true));
  assert.ok(!canModerateCall(member, false));
  assert.ok(canModerateCall(roomAdmin, false));
  assert.ok(canModerateCall(wsAdminInRoom, false));
  assert.ok(!canModerateCall(wsAdminOutside, true));
});

test('account changes', () => {
  const admin = { id: 'a', role: 'admin', status: 'active' } as const;
  const other = { id: 'b', role: 'admin', status: 'active' } as const;
  const invited = { id: 'c', role: 'member', status: 'invited' } as const;
  assert.equal(canChangeAccount(admin, admin, 'disable', 2), 'not_on_self');
  assert.equal(canChangeAccount(admin, other, 'make_member', 1), 'last_admin');
  assert.equal(canChangeAccount(admin, other, 'make_member', 2), null);
  assert.equal(canChangeAccount(admin, invited, 'resend', 1), null);
  assert.equal(canChangeAccount(admin, other, 'resend', 2), 'not_invited');
  assert.equal(canChangeAccount({ ...invited, status: 'active' }, other, 'disable', 2), 'forbidden');
});

test('csv import', () => {
  const rows = parseAccountsCsv('Name;E-Mail;Rolle\nNora Fischer;Nora@Studio.example;Admin\n,tom@x.example\nkaputt;keine-mail\n');
  assert.deepEqual(rows, [
    { name: 'Nora Fischer', email: 'nora@studio.example', role: 'admin' },
    { name: 'tom', email: 'tom@x.example', role: 'member' },
  ]);
});
