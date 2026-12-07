import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

const g = globalThis as unknown as { pcDb?: ReturnType<typeof make> };
const make = () => drizzle(postgres(process.env.DATABASE_URL!, { max: 10 }), { schema, casing: 'snake_case' });
export const db = (g.pcDb ??= make());
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// All tenant data goes through here: RLS only shows rows of this workspace.
export function withTenant<T>(workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspaceId}, true)`);
    return fn(tx);
  });
}
