// Runs as DB owner: ensures the app role (no owner, no superuser, so RLS applies), then applies drizzle/ migrations.
// Idempotent; runs on every container start. Role name and password come from DATABASE_URL.
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const app = new URL(process.env.DATABASE_URL!);
const role = decodeURIComponent(app.username);
const password = decodeURIComponent(app.password);
const sql = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });

try {
  const [{ owner }] = await sql`select current_user as owner`;
  const [exists] = await sql`select 1 from pg_roles where rolname = ${role}`;
  await sql.unsafe(`${exists ? 'ALTER' : 'CREATE'} ROLE "${role}" LOGIN PASSWORD '${password.replaceAll("'", "''")}'`);
  await sql.unsafe(`GRANT USAGE ON SCHEMA public TO "${role}"`);
  await sql.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${role}"`);
  await sql.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${role}"`);
  await migrate(drizzle(sql), { migrationsFolder: new URL('../drizzle', import.meta.url).pathname });
  console.log('migrations applied');
} finally {
  await sql.end();
}
