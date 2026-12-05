import { PublicHeader } from '@/components/public-header';
import { getSession } from '@/server/auth';

export const dynamic = 'force-dynamic';

export default async function ExploreLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  return (
    <div className="min-h-dvh bg-bg">
      <PublicHeader signedIn={!!session} />
      <main id="main" className="mx-auto max-w-5xl px-4 pb-16 pt-6 md:px-8 md:pt-10">
        {children}
      </main>
    </div>
  );
}
