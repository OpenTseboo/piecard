import { sql } from 'drizzle-orm';
import { type AnyPgColumn, bigint, boolean, check, index, integer, jsonb, pgPolicy, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { Sounds } from './sounds.ts';

// Every content table carries workspace_id and this policy. The app connects as piecard_app
// (no owner, no superuser) and sets app.workspace_id per transaction (lib/db.ts withTenant).
const tenantCheck = sql`workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid`;
const tenant = () => pgPolicy('tenant_isolation', { for: 'all', using: tenantCheck, withCheck: tenantCheck });
const ts = () => timestamp({ withTimezone: true });
const workspaceId = () => uuid().notNull().references(() => workspace.id, { onDelete: 'cascade' });

export const workspace = pgTable('workspace', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  tenantDomain: text().notNull().unique(),
  guestPolicy: jsonb().notNull().default({ guests_see_history: true }),
  retention: jsonb().notNull().default({}),
  transcripts: boolean().notNull().default(true), // voice message transcripts (Whisper), switchable per workspace
  phone: boolean().notNull().default(true), // SIP telephony, switchable per workspace
  createdAt: ts().notNull().defaultNow(),
});

// ponytail: accounts are per tenant (no global user + membership table). Tenants are isolated
// installations with their own login; the same e-mail in two tenants is two accounts.
export const user = pgTable('user', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  email: text().notNull(), // stored lowercase
  name: text().notNull(),
  role: text({ enum: ['admin', 'member', 'guest'] }).notNull().default('member'),
  status: text({ enum: ['invited', 'active', 'disabled'] }).notNull().default('invited'),
  passwordHash: text(),
  totpSecret: text(),
  totpRequired: boolean().notNull().default(false),
  lastActiveAt: ts(),
  readReceipts: boolean().notNull().default(true), // off: sends none and sees none
  quickReactions: jsonb().$type<string[]>(),
  sounds: jsonb().$type<Partial<Sounds>>().notNull().default({}), // ringtones, do not disturb, notification levels (lib/sounds.ts)
  // Guests (role guest) are accounts too, so sessions, messages and calls work unchanged. Call-only guests get a
  // placeholder e-mail. status invited = waiting room, active = admitted, disabled = declined, revoked or call over.
  inviteLinkId: uuid().references((): AnyPgColumn => inviteLink.id, { onDelete: 'set null' }),
  company: text(),
  avatarKey: text(), // profile picture in the upload dir (<workspace>/<uuid>), 256 px square; new key per upload
  statusText: text(), // "Im Urlaub", shown to members (not guests) until statusUntil (null: until cleared)
  statusUntil: ts(),
  phoneSeenAt: ts(), // missed-call badge counts phone_call rows after this
  createdAt: ts().notNull().defaultNow(),
}, (t) => [unique().on(t.workspaceId, t.email), tenant()]);

// Sessions, one-time links (invite: 7 days, magic: 15 min) and MCP access tokens (Bearer, 1 year, label in userAgent). Only the sha256 of a token is stored.
export const authToken = pgTable('auth_token', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  kind: text({ enum: ['session', 'invite', 'magic', 'mcp'] }).notNull(),
  tokenHash: text().notNull().unique(),
  mfaPassed: boolean().notNull().default(false),
  userAgent: text(),
  expiresAt: ts().notNull(),
  createdAt: ts().notNull().defaultNow(),
}, () => [tenant()]);

export const conversation = pgTable('conversation', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  kind: text({ enum: ['dm', 'group_dm', 'group', 'guest_room'] }).notNull(),
  name: text(),
  description: text(),
  createdBy: uuid().references(() => user.id, { onDelete: 'set null' }),
  lastMessageAt: ts().notNull().defaultNow(),
  createdAt: ts().notNull().defaultNow(),
}, () => [tenant()]);

export const participant = pgTable('participant', {
  workspaceId: workspaceId(),
  conversationId: uuid().notNull().references(() => conversation.id, { onDelete: 'cascade' }),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  role: text({ enum: ['admin', 'member', 'guest', 'call_guest'] }).notNull().default('member'), // call_guest: only while the call runs
  historyFrom: bigint({ mode: 'number' }).notNull().default(0), // sees only messages with a higher id (guests without history)
  lastReadMessageId: bigint({ mode: 'number' }).notNull().default(0), // own unread count
  seenMessageId: bigint({ mode: 'number' }).notNull().default(0), // what others see as "seen": stands still during "do not disturb"
  lastReadAt: ts(), // time of seenMessageId
}, (t) => [primaryKey({ columns: [t.conversationId, t.userId] }), index().on(t.userId), tenant()]);

export const message = pgTable('message', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  workspaceId: workspaceId(),
  conversationId: uuid().notNull().references(() => conversation.id, { onDelete: 'cascade' }),
  authorId: uuid().notNull().references(() => user.id),
  clientId: text().notNull(), // dedupes retries from the offline queue
  body: jsonb().$type<{ text: string; call?: 'missed' }>().notNull(), // call: system line "missed call"
  replyToId: bigint({ mode: 'number' }), // answer with quote, shown in the main log
  threadRootId: bigint({ mode: 'number' }), // thread reply, shown in the thread panel
  alsoInChannel: boolean().notNull().default(false), // thread reply that is also posted to the log
  editedAt: ts(),
  deletedAt: ts(), // body is emptied, "message deleted" stays
  createdAt: ts().notNull().defaultNow(),
}, (t) => [
  unique().on(t.authorId, t.clientId), index().on(t.conversationId, t.id), index().on(t.threadRootId),
  index('message_search').using('gin', sql`to_tsvector('german', ${t.body}->>'text')`),
  tenant(),
]);

export const reaction = pgTable('reaction', {
  workspaceId: workspaceId(),
  messageId: bigint({ mode: 'number' }).notNull().references(() => message.id, { onDelete: 'cascade' }),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  emoji: text().notNull(),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.messageId, t.userId, t.emoji] }), tenant()]);

// Uploaded before the message is sent (messageId null), bound to it on send. Files live on disk under storageKey.
export const attachment = pgTable('attachment', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  conversationId: uuid().notNull().references(() => conversation.id, { onDelete: 'cascade' }),
  messageId: bigint({ mode: 'number' }).references(() => message.id, { onDelete: 'cascade' }),
  uploaderId: uuid().notNull().references(() => user.id),
  kind: text({ enum: ['file', 'image', 'voice'] }).notNull(),
  storageKey: text().notNull(),
  name: text().notNull(),
  mime: text().notNull(),
  size: bigint({ mode: 'number' }).notNull(),
  durationMs: integer(),
  waveform: jsonb().$type<number[]>(),
  transcript: text(),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [index().on(t.messageId), index().on(t.conversationId), tenant()]);

// One running call per conversation (endedAt null). LiveKit room name is "<workspaceId>.<id>" so the webhook finds the tenant.
// participants: user ids currently in the room, maintained by the LiveKit webhook.
export const call = pgTable('call', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  conversationId: uuid().notNull().references(() => conversation.id, { onDelete: 'cascade' }),
  startedBy: uuid().notNull().references(() => user.id),
  e2eeKey: text().notNull(), // handed only to participants; the media server never sees it
  participants: jsonb().$type<string[]>().notNull().default([]),
  answered: boolean().notNull().default(false), // someone besides the starter joined
  startedAt: ts().notNull().defaultNow(),
  endedAt: ts(),
}, (t) => [uniqueIndex('call_running').on(t.conversationId).where(sql`ended_at is null`), tenant()]);

// Guest links. The token is not stored: it is an HMAC of the id (lib/guests.ts), so the link can be copied again later.
// callId: valid only while this call runs ("only this call"). expiresAt null: until revoked. maxUses null: unlimited.
export const inviteLink = pgTable('invite_link', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  conversationId: uuid().notNull().references(() => conversation.id, { onDelete: 'cascade' }),
  createdBy: uuid().references((): AnyPgColumn => user.id, { onDelete: 'set null' }),
  tokenHash: text().notNull().unique(),
  label: text(), // e-mail of a personal invite
  scope: text({ enum: ['call', 'room'] }).notNull(),
  callId: uuid().references(() => call.id, { onDelete: 'cascade' }),
  expiresAt: ts(),
  maxUses: integer(),
  uses: integer().notNull().default(0),
  waitingRoom: boolean().notNull().default(true),
  allowDraw: boolean().notNull().default(true),
  allowScreenshare: boolean().notNull().default(false),
  passcodeHash: text(),
  revokedAt: ts(),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [index().on(t.conversationId), tenant()]);

// For admins: links created and revoked, guests admitted.
export const auditLog = pgTable('audit_log', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  workspaceId: workspaceId(),
  actorId: uuid().references(() => user.id, { onDelete: 'set null' }), // null: the link let the guest in (no waiting room)
  action: text({ enum: ['link_created', 'link_revoked', 'guest_admitted', 'sip_saved', 'sip_deleted'] }).notNull(),
  target: text().notNull(), // human-readable: room and link or guest name
  createdAt: ts().notNull().defaultNow(),
}, (t) => [index().on(t.workspaceId, t.createdAt), tenant()]);

// Own ringtones: private to the uploader, max 10 per user, max 2 MB. File on disk like attachments.
// ponytail: stored as uploaded (no trimming to 30 s, no -16 LUFS, no AAC/Opus): the player loops the first 30 s.
// Server-side ffmpeg transcoding comes with the mobile apps, which need .m4a/.ogg files.
export const ringtone = pgTable('ringtone', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  storageKey: text().notNull(),
  mime: text().notNull(),
  size: integer().notNull(),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [index().on(t.userId), tenant()]);

// "Remind me later" on a message or a declined phone call (exactly one of both): private to the user, one per target.
// Due when at <= now; done = row deleted.
// ponytail: fires in the user's open clients (timer per reminder), no server job; push comes with the mobile apps.
export const reminder = pgTable('reminder', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  messageId: bigint({ mode: 'number' }).references(() => message.id, { onDelete: 'cascade' }),
  phoneCallId: uuid().references((): AnyPgColumn => phoneCall.id, { onDelete: 'cascade' }),
  at: ts().notNull(),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [
  unique().on(t.userId, t.messageId), unique().on(t.userId, t.phoneCallId),
  check('reminder_one_target', sql`num_nonnulls(${t.messageId}, ${t.phoneCallId}) = 1`), tenant(),
]);

// One SIP account per user (easybell or any provider). The password is sealed (lib/sip.ts) and in plain text only in
// the Asterisk account file. Asterisk registers it; web never talks SIP itself.
export const sipAccount = pgTable('sip_account', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  userId: uuid().notNull().unique().references(() => user.id, { onDelete: 'cascade' }),
  provider: text({ enum: ['easybell', 'custom'] }).notNull(),
  server: text().notNull(),
  domain: text(), // SIP domain/realm when it differs from the registrar host (easybell: pbx.easybell.de vs sip.easybell.de)
  username: text().notNull(),
  password: text().notNull(), // sealPassword()
  displayName: text().notNull(),
  number: text().notNull(), // E.164
  transport: text({ enum: ['tls', 'udp', 'tcp'] }).notNull().default('tls'),
  clir: boolean().notNull().default(false), // suppress own number on outgoing calls
  allowPremium: boolean().notNull().default(false), // premium-rate destinations are blocked unless set
  createdAt: ts().notNull().defaultNow(),
}, () => [tenant()]);

// Private phone book of a user. numbers: E.164, searched by the GIN index (numbers @> '[{"number":"+49..."}]').
export const phoneContact = pgTable('phone_contact', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  company: text(),
  role: text(),
  email: text(),
  note: text(),
  tone: text(), // ringtone id; null: the user's phone tone
  ringThrough: boolean().notNull().default(false), // rings even during "do not disturb"
  numbers: jsonb().$type<{ number: string; label: string }[]>().notNull().default([]),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [index().on(t.userId), index('phone_contact_numbers').using('gin', t.numbers), tenant()]);

// Phone call history. LiveKit room "<workspaceId>.<id>" (no E2EE: the call leaves PieCard anyway).
// channel: Asterisk channel of an incoming call while it rings (for Redirect/Hangup via AMI).
export const phoneCall = pgTable('phone_call', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  direction: text({ enum: ['in', 'out'] }).notNull(),
  remote: text().notNull(), // E.164 or as sent by the provider
  contactId: uuid().references(() => phoneContact.id, { onDelete: 'set null' }),
  status: text({ enum: ['ringing', 'answered', 'missed', 'declined', 'failed', 'ended'] }).notNull(),
  channel: text(),
  startedAt: ts().notNull().defaultNow(),
  answeredAt: ts(),
  endedAt: ts(),
}, (t) => [index().on(t.userId, t.startedAt.desc()), tenant()]);
