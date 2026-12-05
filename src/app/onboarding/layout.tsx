import { Logo } from '@/components/logo';
import { SignOutButton } from '@/components/onboarding/sign-out-button';
import { localModeNow } from '@/server/local';

export const dynamic = 'force-dynamic';

export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const local = await localModeNow();
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <header className="flex h-14 items-center justify-between px-4 md:px-8">
        <Logo href="/onboarding" />
        {!local && <SignOutButton />}
      </header>
      <main id="main" className="mx-auto w-full max-w-xl flex-1 px-4 pb-16 pt-8 md:pt-14">
        {children}
      </main>
    </div>
  );
}
