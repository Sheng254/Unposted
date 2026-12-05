'use client';

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body className="flex min-h-dvh items-center justify-center bg-bg text-fg">
        <div className="text-center">
          <h1 className="text-xl font-semibold">Something went wrong</h1>
          <p className="mt-1 text-base text-fg-muted">Please try again.</p>
          <button onClick={reset} className="mt-4 rounded-md border border-border-strong px-3 py-1.5 text-base">
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
