import * as React from 'react';
import { cn } from '@/lib/cn';

export const inputClass =
  'w-full rounded-md border border-border-strong bg-surface px-2.5 text-base text-fg placeholder:text-fg-subtle shadow-sm transition-colors hover:border-fg-subtle focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-0 focus-visible:border-transparent disabled:opacity-60 aria-[invalid=true]:border-danger';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => <input ref={ref} className={cn(inputClass, 'h-8', className)} {...props} />,
);
Input.displayName = 'Input';

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea ref={ref} className={cn(inputClass, 'min-h-24 py-2 leading-relaxed', className)} {...props} />
  ),
);
Textarea.displayName = 'Textarea';

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select ref={ref} className={cn(inputClass, 'h-8 pr-7 appearance-none bg-no-repeat', className)} {...props}>
      {children}
    </select>
  ),
);
Select.displayName = 'Select';
