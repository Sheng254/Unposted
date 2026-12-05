'use client';

import * as React from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { signInWithPassword, signUpWithPassword } from '@/server/actions/account';
import type { ActionResult } from '@/server/action-result';

type Mode = 'login' | 'signup';

const COPY: Record<Mode, { title: string; subtitle: string; submit: string; switchText: string; switchHref: string; switchLink: string }> = {
  login: {
    title: 'Welcome back',
    subtitle: 'Sign in to pick up where you left off.',
    submit: 'Sign in',
    switchText: 'New here?',
    switchHref: '/signup',
    switchLink: 'Create an account',
  },
  signup: {
    title: 'Create your account',
    subtitle: 'It takes about two minutes to set up.',
    submit: 'Create account',
    switchText: 'Already have an account?',
    switchHref: '/login',
    switchLink: 'Sign in',
  },
};

export function AuthForm({ mode, notice }: { mode: Mode; notice?: string | null }) {
  const copy = COPY[mode];
  const action = mode === 'login' ? signInWithPassword : signUpWithPassword;
  const [state, formAction, pending] = React.useActionState<ActionResult<unknown> | null, FormData>(
    async (_prev, formData) => (await action(formData)) ?? null,
    null,
  );
  const error = state && !state.ok ? state.error : null;

  return (
    <div>
      <h1 className="text-xl font-semibold tracking-tight text-fg">{copy.title}</h1>
      <p className="mt-1 text-base text-fg-muted">{copy.subtitle}</p>

      {notice && (
        <p className="mt-6 rounded-md border border-border bg-surface-2 px-3 py-2 text-sm text-fg-muted" role="status">
          {notice}
        </p>
      )}

      <form action={formAction} className="mt-6 flex flex-col gap-4">
        <Field label="Email" htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" required autoFocus />
        </Field>
        <Field label="Password" htmlFor="password" hint={mode === 'signup' ? 'At least 8 characters.' : undefined}>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            minLength={8}
            required
          />
        </Field>
        {error && (
          <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-soft-fg" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" loading={pending}>
          {copy.submit}
        </Button>
      </form>

      <p className="mt-8 text-center text-base text-fg-muted">
        {copy.switchText}{' '}
        <Link href={copy.switchHref} className="font-medium text-accent hover:underline">
          {copy.switchLink}
        </Link>
      </p>
    </div>
  );
}
