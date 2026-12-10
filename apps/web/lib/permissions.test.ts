import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAddMembers, canChangeAccount, canCreateConversation, canEditAccount, canInviteGuests, canModerateCall, canEditRoom, canRead, canStartCall, kindFor, parseAccountsCsv, validateNewConversation } from './permissions.ts';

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
  assert.equal(canChangeAccount(admin, admin, 'logout', 2), 'not_on_self');
  assert.equal(canChangeAccount(admin, other, 'logout', 2), null);
  assert.equal(canChangeAccount(admin, other, 'reset_password', 2), null);
  assert.equal(canChangeAccount(admin, invited, 'reset_password', 2), 'not_active');
});

test('full account edit', () => {
  const admin = { id: 'a', role: 'admin', status: 'active' } as const;
  const other = { id: 'b', role: 'admin', status: 'active' } as const;
  const invited = { id: 'c', role: 'member', status: 'invited' } as const;
  assert.equal(canEditAccount(admin, other, { role: 'member', status: 'active' }, 1, true), 'last_admin');
  assert.equal(canEditAccount(admin, other, { role: 'admin', status: 'invited' }, 1, true), 'last_admin');
  assert.equal(canEditAccount(admin, other, { role: 'member', status: 'disabled' }, 2, true), null);
  assert.equal(canEditAccount(admin, admin, { role: 'admin', status: 'disabled' }, 2, true), 'not_on_self');
  assert.equal(canEditAccount(admin, admin, { role: 'admin', status: 'active' }, 1, true), null);
  assert.equal(canEditAccount(admin, invited, { role: 'member', status: 'active' }, 1, false), 'no_password');
  assert.equal(canEditAccount(admin, invited, { role: 'admin', status: 'active' }, 1, true), null);
  assert.equal(canEditAccount({ ...invited, status: 'active' }, other, { role: 'admin', status: 'active' }, 2, true), 'forbidden');
});

test('csv import', () => {
  const rows = parseAccountsCsv('Name;E-Mail;Rolle\nNora Fischer;Nora@Studio.example;Admin\n,tom@x.example\nkaputt;keine-mail\n');
  assert.deepEqual(rows, [
    { name: 'Nora Fischer', email: 'nora@studio.example', role: 'admin' },
    { name: 'tom', email: 'tom@x.example', role: 'member' },
  ]);
});

test('guests', () => {
  const roomGuest = { wsRole: 'guest', roomRole: 'guest' } as const;
  const callGuest = { wsRole: 'guest', roomRole: 'call_guest' } as const;
  for (const g of [roomGuest, callGuest]) {
    assert.ok(canRead(g));
    assert.ok(!canStartCall(g));
    assert.ok(!canModerateCall(g, true), 'guests never admit or moderate');
    assert.ok(!canAddMembers('guest_room', g));
    assert.ok(!canInviteGuests('guest_room', g));
  }
  assert.ok(!canCreateConversation('guest'));
  assert.ok(canInviteGuests('guest_room', roomAdmin));
  assert.ok(canInviteGuests('guest_room', wsAdminInRoom));
  assert.ok(!canInviteGuests('guest_room', member));
  assert.ok(!canInviteGuests('group', roomAdmin), 'only rooms with guests');
  assert.ok(!canInviteGuests('guest_room', wsAdminOutside));
  assert.ok(canModerateCall(member, true));
});
