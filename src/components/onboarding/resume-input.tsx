'use client';

import * as React from 'react';
import { FileText, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { importResume, type ImportedResume } from '@/server/actions/profile';

const MAX_BYTES = 5 * 1024 * 1024;
const MIN_TEXT_CHARS = 120;
const ACCEPT = '.pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown';

function checkFile(file: File): string | null {
  const name = file.name.toLowerCase();
  if (!/\.(pdf|docx|txt|md|markdown)$/.test(name)) return 'Choose a PDF, DOCX or TXT file, or paste your resume text instead.';
  if (file.size === 0) return 'That file is empty. Choose your resume file again.';
  if (file.size > MAX_BYTES) return 'That file is over 5 MB. Choose a smaller file, or paste the text instead.';
  return null;
}

function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface ResumeInputProps {
  onImported: (parsed: ImportedResume) => void | Promise<void>;
  submitLabel?: string;
  disabled?: boolean;
  /** Extra controls rendered next to the submit button, e.g. a Cancel button in a dialog. */
  secondaryAction?: React.ReactNode;
}

/** Upload (drag and drop or browse) or paste a resume, then send it to importResume. */
export function ResumeInput({ onImported, submitLabel = 'Continue', disabled, secondaryAction }: ResumeInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [mode, setMode] = React.useState<'file' | 'text'>('file');
  const [file, setFile] = React.useState<File | null>(null);
  const [text, setText] = React.useState('');
  const [dragging, setDragging] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();

  const pick = (f: File | undefined) => {
    if (!f) return;
    const problem = checkFile(f);
    setError(problem);
    setFile(problem ? null : f);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled || pending) return;
    const formData = new FormData();
    if (mode === 'file') {
      if (!file) return setError('Choose your resume file first, or paste the text instead.');
      formData.set('file', file);
    } else {
      if (text.trim().length < MIN_TEXT_CHARS) return setError('Paste your full resume text. A few lines isn’t enough to work with.');
      formData.set('text', text);
    }
    setError(null);
    startTransition(async () => {
      const result = await importResume(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      await onImported(result.data);
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      {mode === 'file' ? (
        <div>
          <input
            ref={inputRef}
            id="resume-file"
            type="file"
            accept={ACCEPT}
            className="sr-only"
            disabled={disabled || pending}
            onChange={(e) => {
              pick(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {file ? (
            <div className="flex items-center gap-3 rounded-lg border border-border bg-surface-2 px-4 py-3">
              <FileText className="size-4 shrink-0 text-fg-subtle" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-medium text-fg">{file.name}</p>
                <p className="text-sm text-fg-subtle">{formatSize(file.size)}</p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Remove file"
                disabled={pending}
                onClick={() => setFile(null)}
              >
                <X />
              </Button>
            </div>
          ) : (
            <label
              htmlFor="resume-file"
              onDragOver={(e) => {
                e.preventDefault();
                if (!disabled) setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (!disabled) pick(e.dataTransfer.files?.[0]);
              }}
              className={cn(
                'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-surface px-6 py-10 text-center transition-colors hover:bg-surface-2',
                dragging && 'border-accent bg-accent-soft',
                disabled && 'pointer-events-none opacity-60',
              )}
            >
              <span className="flex size-9 items-center justify-center rounded-md bg-surface-3 text-fg-muted">
                <Upload className="size-4" aria-hidden="true" />
              </span>
              <span className="text-base font-medium text-fg">Drop your resume here, or click to browse</span>
              <span className="text-sm text-fg-subtle">PDF, DOCX or TXT, up to 5 MB</span>
            </label>
          )}
        </div>
      ) : (
        <Field label="Resume text" htmlFor="resume-text" hint="Paste the whole thing. Formatting doesn’t matter.">
          <Textarea
            id="resume-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="min-h-56"
            disabled={disabled || pending}
            autoFocus
          />
        </Field>
      )}

      <button
        type="button"
        onClick={() => {
          setMode(mode === 'file' ? 'text' : 'file');
          setError(null);
        }}
        disabled={pending}
        className="self-start text-sm text-accent hover:underline underline-offset-4 disabled:opacity-50"
      >
        {mode === 'file' ? 'Paste text instead' : 'Upload a file instead'}
      </button>

      {error && (
        <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-soft-fg" role="alert">
          {error}
        </p>
      )}

      <p className="text-sm text-fg-subtle">
        Your resume is sent to an AI model to extract your experience. You can edit everything afterwards.
      </p>

      <div className="flex items-center justify-end gap-2">
        {secondaryAction}
        <Button type="submit" variant="primary" loading={pending} disabled={disabled}>
          {pending ? 'Reading your resume…' : submitLabel}
        </Button>
      </div>
      {pending && (
        <p className="text-right text-sm text-fg-subtle" role="status">
          Keep this page open while we read it.
        </p>
      )}
    </form>
  );
}
