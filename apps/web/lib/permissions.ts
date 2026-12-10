// Pure rules from the spec's role matrix (M1 part). Unit-tested in permissions.test.ts.
export type Kind = 'dm' | 'group_dm' | 'group' | 'guest_room';
export type WsRole = 'admin' | 'member' | 'guest';
export type RoomRole = 'admin' | 'member' | 'guest' | 'call_guest';
export type Member = { wsRole: WsRole; roomRole: RoomRole | null }; // roomRole null = not a participant

// Group DM 3–15 including the creator, DM exactly 2. Rooms need a name.
export function validateNewConversation(kind: Kind, memberCount: number, name: string | null): string | null {
  if (kind === 'dm') return memberCount === 2 ? null : 'dm_needs_two';
  if (kind === 'group_dm') return memberCount >= 3 && memberCount <= 15 ? null : 'group_dm_size';
  return name?.trim() ? null : 'name_required';
}

// Picks the type from the "new conversation" form: a name makes a team group.
export function kindFor(otherCount: number, name: string | null): Kind {
  if (name?.trim()) return 'group';
  return otherCount === 1 ? 'dm' : 'group_dm';
}

export const canRead = (m: Member) => m.roomRole !== null;

// Workspace admins only act inside rooms they belong to: they cannot see others' content.
const roomAdmin = (m: Member) => m.roomRole === 'admin' || (m.roomRole !== null && m.wsRole === 'admin');
const isMember = (m: Member) => m.roomRole === 'admin' || m.roomRole === 'member';

// Guests only ever see the room or call they were invited to.
export const canCreateConversation = (role: WsRole) => role !== 'guest';
export const canStartCall = (m: Member) => isMember(m);
export const canInviteGuests = (kind: Kind, m: Member) => kind === 'guest_room' && roomAdmin(m);

export function canAddMembers(kind: Kind, m: Member): boolean {
  if (kind === 'group') return isMember(m);
  if (kind === 'guest_room') return roomAdmin(m);
  return false; // DMs and group DMs keep their members
}

export const canEditRoom = (kind: Kind, m: Member) => (kind === 'group' || kind === 'guest_room') && roomAdmin(m);

// Mute/remove others and end the call for everyone: whoever started it and room admins.
// The same people admit guests from the waiting room.
export const canModerateCall = (m: Member, isStarter: boolean) => isMember(m) && (isStarter || roomAdmin(m));

export const canManageAccounts = (role: WsRole) => role === 'admin';

type Account = { id: string; role: WsRole; status: 'invited' | 'active' | 'disabled' };
export type AccountAction = 'disable' | 'enable' | 'make_admin' | 'make_member' | 'require_2fa' | 'drop_2fa' | 'resend' | 'reset_password' | 'logout';

// activeAdmins: number of active admins in the workspace, so the last one cannot lock everyone out.
export function canChangeAccount(actor: Account, target: Account, action: AccountAction, activeAdmins: number): string | null {
  if (actor.role !== 'admin') return 'forbidden';
  const self = actor.id === target.id;
  if (self && (action === 'disable' || action === 'make_member' || action === 'logout')) return 'not_on_self';
  const removesAdmin = target.role === 'admin' && target.status === 'active' && (action === 'disable' || action === 'make_member');
  if (removesAdmin && activeAdmins <= 1) return 'last_admin';
  if (action === 'resend' && target.status !== 'invited') return 'not_invited';
  if (action === 'enable' && target.status !== 'disabled') return 'not_disabled';
  if (action === 'reset_password' && target.status !== 'active') return 'not_active';
  return null;
}

// Full edit form: role and status changes follow the row-menu rules; leaving "active" counts as disabling.
export function canEditAccount(actor: Account, target: Account, next: { role: 'admin' | 'member'; status: Account['status'] }, activeAdmins: number, hasPassword: boolean): string | null {
  const checks: AccountAction[] = ['make_admin']; // plain admin check
  if (target.role === 'admin' && next.role === 'member') checks.push('make_member');
  if (target.status === 'active' && next.status !== 'active') checks.push('disable');
  for (const a of checks) { const e = canChangeAccount(actor, target, a, activeAdmins); if (e) return e; }
  return next.status === 'active' && !hasPassword ? 'no_password' : null;
}

// CSV import: "name,email[,role]" per line, comma or semicolon (German Excel). Header line optional.
// ponytail: no quoted fields; names with commas need semicolons.
export function parseAccountsCsv(text: string): { name: string; email: string; role: 'admin' | 'member' }[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .map((l) => l.split(/[;,]/).map((c) => c.trim()))
    .filter(([, email]) => email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    .map(([name, email, role]) => ({
      name: name || email.split('@')[0],
      email: email.toLowerCase(),
      role: /^admin$/i.test(role ?? '') ? 'admin' : 'member',
    }));
}
