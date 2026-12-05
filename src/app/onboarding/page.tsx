import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { OnboardingFlow } from '@/components/onboarding/onboarding-flow';
import { requirePageSession } from '@/server/auth';

export const metadata: Metadata = { title: 'Get started' };

function decodeList(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split('|')
    .map((s) => s.trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 8);
}

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string; roles?: string; industries?: string }>;
}) {
  const { profile } = await requirePageSession({ onboarded: false });
  if (profile.onboarded_at) redirect('/today');

  const params = await searchParams;
  const step = params.step === '2' ? 2 : 1;

  return (
    <OnboardingFlow
      step={step}
      profile={profile}
      suggestedRoles={decodeList(params.roles)}
      suggestedIndustries={decodeList(params.industries)}
    />
  );
}
