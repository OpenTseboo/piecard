import { createHash, randomBytes } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type postgres from 'postgres';

// Logs in by minting an invite token for the account and activating it.
export async function login(sql: postgres.Sql, page: Page, email: string) {
  const token = randomBytes(32).toString('base64url');
  await sql`update "user" set status = 'invited' where email = ${email}`;
  await sql`insert into auth_token (workspace_id, user_id, kind, token_hash, expires_at)
    select workspace_id, id, 'invite', ${createHash('sha256').update(token).digest('hex')}, now() + interval '1 day' from "user" where email = ${email}`;
  await page.goto(`/auth/invite/${token}`);
  await page.getByLabel(/Passwort \(/).fill('sehr-geheim-123');
  await page.getByLabel('Passwort wiederholen').fill('sehr-geheim-123');
  await page.getByRole('button', { name: 'Konto aktivieren' }).click();
  await expect(page).not.toHaveURL(/\/auth\//);
}
