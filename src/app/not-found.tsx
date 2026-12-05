import Link from 'next/link';
import { Logo } from '@/components/logo';
import { Button } from '@/components/ui/button';

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4 text-center">
      <Logo />
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-fg">Page not found</h1>
        <p className="mt-1 text-base text-fg-muted">The link may be broken, or the page may have moved.</p>
      </div>
      <Button asChild variant="secondary">
        <Link href="/today">Go to Today</Link>
      </Button>
    </div>
  );
}
