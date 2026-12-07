import { sql } from 'drizzle-orm';
import { bigint, boolean, index, jsonb, pgPolicy, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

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
  createdAt: ts().notNull().defaultNow(),
});

// ponytail: accounts are per tenant (no global user + membership table). Tenants are isolated
// installations with their own login; the same e-mail in two tenants is two accounts.
export const user = pgTable('user', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  email: text().notNull(), // stored lowercase
  name: text().notNull(),
  role: text({ enum: ['admin', 'member'] }).notNull().default('member'),
  status: text({ enum: ['invited', 'active', 'disabled'] }).notNull().default('invited'),
  passwordHash: text(),
  totpSecret: text(),
  totpRequired: boolean().notNull().default(false),
  lastActiveAt: ts(),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [unique().on(t.workspaceId, t.email), tenant()]);

// Sessions and one-time links (invite: 7 days, magic: 15 min). Only the sha256 of a token is stored.
export const authToken = pgTable('auth_token', {
  id: uuid().primaryKey().defaultRandom(),
  workspaceId: workspaceId(),
  userId: uuid().notNull().references(() => user.id, { onDelete: 'cascade' }),
  kind: text({ enum: ['session', 'invite', 'magic'] }).notNull(),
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
  role: text({ enum: ['admin', 'member'] }).notNull().default('member'),
  lastReadMessageId: bigint({ mode: 'number' }).notNull().default(0),
}, (t) => [primaryKey({ columns: [t.conversationId, t.userId] }), index().on(t.userId), tenant()]);

export const message = pgTable('message', {
  id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  workspaceId: workspaceId(),
  conversationId: uuid().notNull().references(() => conversation.id, { onDelete: 'cascade' }),
  authorId: uuid().notNull().references(() => user.id),
  clientId: text().notNull(), // dedupes retries from the offline queue
  body: jsonb().$type<{ text: string }>().notNull(),
  createdAt: ts().notNull().defaultNow(),
}, (t) => [unique().on(t.authorId, t.clientId), index().on(t.conversationId, t.id), tenant()]);
