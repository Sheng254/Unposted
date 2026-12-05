import type { Metadata } from 'next';
import { PageHeader } from '@/components/ui/page-header';
import { AboutForm } from '@/components/profile/about-form';
import { ExperienceCard } from '@/components/profile/experience-card';
import { PreferencesForm } from '@/components/profile/preferences-form';
import { ProfileStrength } from '@/components/profile/profile-strength';
import { SkillsForm } from '@/components/profile/skills-form';
import { TargetsForm } from '@/components/profile/targets-form';
import { requirePageSession } from '@/server/auth';

export const metadata: Metadata = { title: 'Profile' };

export default async function ProfilePage() {
  const { profile } = await requirePageSession();
  // Remount the forms after a save or resume import so they show what's stored.
  const version = profile.updated_at;

  return (
    <div className="max-w-3xl">
      <PageHeader title="Profile" description="This is what we match companies against." />
      <ProfileStrength profile={profile} />
      <div className="flex flex-col gap-6">
        <AboutForm key={`about-${version}`} profile={profile} />
        <SkillsForm key={`skills-${version}`} profile={profile} />
        <TargetsForm key={`targets-${version}`} profile={profile} />
        <PreferencesForm key={`preferences-${version}`} profile={profile} />
        <ExperienceCard profile={profile} />
      </div>
    </div>
  );
}
