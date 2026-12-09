import { isNotNull } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { withTenant } from '@/lib/db';
import { user } from '@/lib/schema';

// Profile pictures without passing them through every component: one CSS rule per user with a picture puts it on
// every <Avatar data-u=…>, server and client rendered alike. Ids and keys are uuids, safe inside CSS.
// ponytail: one rule per user with a picture in the workspace; a lookup per avatar if workspaces get very large.
export async function AvatarStyles() {
  const s = await getSession();
  if (!s) return null;
  const rows = await withTenant(s.workspace.id, (tx) => tx.select({ id: user.id, key: user.avatarKey }).from(user).where(isNotNull(user.avatarKey)));
  if (!rows.length) return null;
  const css = rows.map((r) => `.avatar[data-u="${r.id}"]{background-image:url(/api/avatar/${r.id}/${r.key!.split('/').pop()})!important;color:transparent!important}`).join('');
  return <style>{css}</style>;
}
