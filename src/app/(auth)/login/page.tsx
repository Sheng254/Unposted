import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthForm } from '@/components/auth/auth-form';
import { getSession } from '@/server/auth';
import { localModeNow } from '@/server/local';
import { LOCAL_SESSION_PATH } from '@/lib/local-mode';

export const metadata: Metadata = { title: 'Sign in' };

const NOTICES: Record<string, string> = {
  expired: 'Your session has ended. Please sign in again.',
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; notice?: string }> }) {
  if (await getSession()) redirect('/today');
  if (await localModeNow()) redirect(LOCAL_SESSION_PATH);
  const { error, notice } = await searchParams;
  return <AuthForm mode="login" notice={NOTICES[error ?? notice ?? ''] ?? null} />;
}
