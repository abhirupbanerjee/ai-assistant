import { getCurrentUser } from '@/lib/auth';
import { getDb } from '@/lib/db/kysely';
import { resolveActiveOrganizationIdByUserId } from '@/lib/org-membership';
import { getBrandingSettings } from '@/lib/db/compat';
import WorkspaceShell from '@/components/layout/WorkspaceShell';
import { redirect } from 'next/navigation';

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect('/auth/signin');

  const db = await getDb();
  const account = await db.selectFrom('users').select('id')
    .where('email', '=', user.email.toLowerCase()).executeTakeFirst();
  const [organizationId, brand] = await Promise.all([
    resolveActiveOrganizationIdByUserId(account?.id, db), getBrandingSettings(),
  ]);
  const organization = organizationId == null ? null : await db.selectFrom('organizations')
    .select('name').where('id', '=', organizationId).executeTakeFirst();
  const scope = JSON.stringify([account?.id ?? user.email.toLowerCase(), organizationId]);

  return <WorkspaceShell key={scope} scope={scope} email={user.email} organization={organization?.name}
    brand={brand.botName || 'AI Assistant'} icon={brand.botIcon || 'ai-neural'}>
    {children}
  </WorkspaceShell>;
}
