'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { exportMyData } from '@/server/actions/account';

function today() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function ExportButton() {
  const [pending, startTransition] = React.useTransition();

  const run = () =>
    startTransition(async () => {
      const result = await exportMyData();
      if (!result.ok) return void toast.error(result.error);
      const url = URL.createObjectURL(new Blob([result.data], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `unposted-export-${today()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('Your export has downloaded.');
    });

  return (
    <Button variant="secondary" loading={pending} onClick={run}>
      {!pending && <Download />}
      Export my data
    </Button>
  );
}
