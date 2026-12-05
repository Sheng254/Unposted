import Link from 'next/link';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';

/** Header for pages anyone can see: the landing page and Explore. */
export function PublicHeader({ signedIn }: { signedIn: boolean }) {
  return (
    <header className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4 md:px-8">
      <Logo />
      <nav className="flex items-center gap-1">
        <Button asChild variant="ghost" size="sm">
          <Link href="/explore">Explore</Link>
        </Button>
        <ThemeToggle />
        {signedIn ? (
          <Button asChild variant="primary" size="sm">
            <Link href="/today">Open the app</Link>
          </Button>
        ) : (
          <>
            <Button asChild variant="ghost" size="sm">
              <Link href="/login">Sign in</Link>
            </Button>
            <Button asChild variant="primary" size="sm">
              <Link href="/signup">Create account</Link>
            </Button>
          </>
        )}
      </nav>
    </header>
  );
}
