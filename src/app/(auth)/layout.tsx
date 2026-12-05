import { Logo } from '@/components/logo';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center bg-bg px-4 pt-16 md:pt-24">
      <Logo className="mb-10" />
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}
