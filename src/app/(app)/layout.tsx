import { Logo } from '@/components/logo';
import { CommandPalette } from '@/components/shell/command-palette';
import { MobileTabBar, SidebarNav } from '@/components/shell/nav-links';
import { UserMenu } from '@/components/shell/user-menu';
import { ThemeToggle } from '@/components/theme-toggle';
import { requirePageSession } from '@/server/auth';
import { getTodayQueue } from '@/server/queries/outreach';
import { localModeNow } from '@/server/local';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requirePageSession();
  const queue = await getTodayQueue(session.db, session.userId);
  const outreachCount = queue.followUpsDue.length + queue.drafts.length;
  const { profile } = session;
  const local = await localModeNow();

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface-2 px-3 py-4 md:flex">
        <div className="mb-4 px-1.5">
          <Logo href="/today" />
        </div>
        <div className="mb-4">
          <CommandPalette />
        </div>
        <SidebarNav counts={{ '/outreach': outreachCount }} />
        <div className="mt-auto border-t border-border pt-3">
          <UserMenu name={profile.full_name} email={session.email ?? ''} local={local} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-12 items-center justify-between border-b border-border bg-surface px-4 md:hidden">
          <Logo href="/today" />
          <ThemeToggle />
        </header>
        <main id="main" className="mx-auto w-full max-w-5xl flex-1 px-4 pb-24 pt-6 md:px-8 md:pb-12 md:pt-10">
          {children}
        </main>
      </div>
      <MobileTabBar />
    </div>
  );
}
