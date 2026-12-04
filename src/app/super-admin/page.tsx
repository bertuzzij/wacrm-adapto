import { redirect } from 'next/navigation';
import {
  getSuperAdminSession,
  isSuperAdminConfigured,
} from '@/adapto/super-admin/auth';
import { SuperAdminConsole } from '@/adapto/super-admin/console';

export const dynamic = 'force-dynamic';

export default async function SuperAdminPage() {
  if (!isSuperAdminConfigured()) {
    redirect('/super-admin/login');
  }

  const session = await getSuperAdminSession();
  if (!session) {
    redirect('/super-admin/login');
  }

  return <SuperAdminConsole superAdminEmail={session.email} />;
}
