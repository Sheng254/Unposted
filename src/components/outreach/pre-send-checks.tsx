import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { Card, CardBody, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { CheckItem } from '@/lib/checks';
import { cn } from '@/lib/cn';

const ICON = { ok: CheckCircle2, warn: AlertTriangle, block: XCircle } as const;
const TONE = { ok: 'text-success', warn: 'text-warning', block: 'text-danger' } as const;
const LEVEL_LABEL = { ok: 'Passed', warn: 'Worth a look', block: 'Must fix' } as const;

/** Live checks against the current subject, body and recipient. "block" items prevent sending. */
export function PreSendChecks({ items }: { items: CheckItem[] }) {
  const blocking = items.filter((i) => i.level === 'block').length;
  const warnings = items.filter((i) => i.level === 'warn').length;
  const summary =
    blocking > 0
      ? `Fix ${blocking === 1 ? 'one thing' : `${blocking} things`} before sending.`
      : warnings > 0
        ? 'Ready to send. A few things are worth a second look.'
        : 'Everything looks good.';

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Before you send</CardTitle>
          <CardDescription aria-live="polite">{summary}</CardDescription>
        </div>
      </CardHeader>
      <CardBody>
        <ul className="flex flex-col gap-2.5">
          {items.map((item) => {
            const Icon = ICON[item.level];
            return (
              <li key={item.id} className="flex items-start gap-2">
                <Icon className={cn('mt-0.5 size-4 shrink-0', TONE[item.level])} aria-label={LEVEL_LABEL[item.level]} role="img" />
                <div className="min-w-0">
                  <p className={cn('text-sm', item.level === 'ok' ? 'text-fg-muted' : 'text-fg')}>{item.label}</p>
                  {item.detail && <p className="break-words text-xs text-fg-subtle">{item.detail}</p>}
                </div>
              </li>
            );
          })}
        </ul>
      </CardBody>
    </Card>
  );
}
