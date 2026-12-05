import Link from 'next/link';
import { ArrowRight, ArrowUpRight, FileText, Radar, Send } from 'lucide-react';
import { PublicHeader } from '@/components/public-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SIGNAL_KIND_LABEL, SOURCE_LABEL } from '@/lib/labels';
import { timeAgo } from '@/lib/format';
import { getRecentPublicSignals } from '@/server/queries/public';
import { getSession } from '@/server/auth';
import { localModeNow } from '@/server/local';
import { LOCAL_SESSION_PATH } from '@/lib/local-mode';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

const STEPS = [
  {
    icon: FileText,
    title: 'Start from your resume',
    body: 'Upload it once. We pull out your skills, experience and the roles you’re aiming for. You can edit everything.',
  },
  {
    icon: Radar,
    title: 'See who’s about to hire',
    body: 'We read public signals like funding rounds, product launches and engineering activity, then rank companies by how well they fit you, with the reasons.',
  },
  {
    icon: Send,
    title: 'Write to the right person',
    body: 'Get a short, specific first draft grounded in the signal and your experience. Edit it, then save it to your own Drafts, whether that’s Gmail, Outlook or another inbox. Nothing is sent without you.',
  },
];

export default async function LandingPage() {
  // On your own machine there's nothing to sign up for: go straight into the app.
  if (await localModeNow()) redirect(LOCAL_SESSION_PATH);
  const [signals, session] = await Promise.all([getRecentPublicSignals(6), getSession()]);

  return (
    <div className="min-h-dvh bg-bg">
      <PublicHeader signedIn={!!session} />

      <main className="mx-auto max-w-5xl px-4 md:px-8">
        <section className="pb-16 pt-16 md:pt-24">
          <p className="mb-4 text-sm font-medium text-accent">For people who’d rather not wait for the job post</p>
          <h1 className="max-w-3xl text-2xl font-semibold tracking-tight text-fg md:text-3xl">
            Reach companies before they post the job.
          </h1>
          <p className="mt-5 max-w-2xl text-md text-fg-muted">
            Unposted watches public signals that usually come before hiring, shows you which companies fit your
            background and why, and helps you write a short note to the person who can say yes.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Button asChild variant="primary" size="lg">
              <Link href="/signup">
                Get started
                <ArrowRight />
              </Link>
            </Button>
            <Button asChild variant="secondary" size="lg">
              <Link href="/explore">Look around first</Link>
            </Button>
          </div>
        </section>

        <section className="grid gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-3" aria-label="How it works">
          {STEPS.map(({ icon: Icon, title, body }, i) => (
            <div key={title} className="bg-surface p-6">
              <div className="mb-4 flex items-center gap-2 text-sm text-fg-subtle">
                <span className="tabular">0{i + 1}</span>
                <Icon className="size-4" aria-hidden="true" />
              </div>
              <h2 className="text-md font-semibold text-fg">{title}</h2>
              <p className="mt-2 text-base text-fg-muted">{body}</p>
            </div>
          ))}
        </section>

        {signals.length > 0 && (
          <section className="py-16" aria-labelledby="recent-signals">
            <div className="mb-4 flex items-end justify-between gap-4">
              <div>
                <h2 id="recent-signals" className="text-lg font-semibold tracking-tight text-fg">
                  Recent signals
                </h2>
                <p className="mt-1 text-base text-fg-muted">Pulled from public sources in the last few days. Every item links to its source.</p>
              </div>
              <Link href="/explore" className="shrink-0 text-sm text-accent hover:underline">
                See all companies
              </Link>
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
              {signals.map((s) => (
                <li key={s.id}>
                  <a
                    href={s.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="group flex items-start gap-4 px-4 py-3 hover:bg-surface-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-base text-fg">{s.title}</p>
                      <p className="mt-0.5 text-sm text-fg-subtle">
                        {s.companyName} · {SOURCE_LABEL[s.source]} · {timeAgo(s.publishedAt)}
                      </p>
                    </div>
                    <Badge tone="neutral">{SIGNAL_KIND_LABEL[s.kind]}</Badge>
                    <ArrowUpRight className="size-4 shrink-0 text-fg-subtle group-hover:text-fg" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="border-t border-border py-16">
          <h2 className="text-lg font-semibold tracking-tight text-fg">You stay in control</h2>
          <dl className="mt-6 grid gap-6 md:grid-cols-3">
            <div>
              <dt className="text-base font-medium text-fg">Drafts, not autopilot</dt>
              <dd className="mt-1 text-base text-fg-muted">Notes go to your own Drafts folder. You review and send them yourself.</dd>
            </div>
            <div>
              <dt className="text-base font-medium text-fg">Sensible limits</dt>
              <dd className="mt-1 text-base text-fg-muted">A daily send cap, and we won’t let you email the same person twice within 30 days.</dd>
            </div>
            <div>
              <dt className="text-base font-medium text-fg">Your data, plainly</dt>
              <dd className="mt-1 text-base text-fg-muted">An AI model reads your resume, labels unclear headlines and writes first drafts. Everything it writes is checked, and you can export or delete your data from Settings.</dd>
            </div>
          </dl>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-4 text-sm text-fg-subtle md:px-8">
          <span>Unposted</span>
          <span>Signals from news, company job boards, Hacker News, GitHub and SEC filings</span>
        </div>
      </footer>
    </div>
  );
}
