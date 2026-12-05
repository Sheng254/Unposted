import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/auth/auth-form';
import { getSession } from '@/server/auth';
import { localModeNow } from '@/server/local';
import { LOCAL_SESSION_PATH } from '@/lib/local-mode';

export const metadata: Metadata = { title: 'Create account' };

export default async function SignupPage() {
  if (await getSession()) redirect('/today');
  if (await localModeNow()) redirect(LOCAL_SESSION_PATH);
  return <AuthForm mode="signup" />;
}
