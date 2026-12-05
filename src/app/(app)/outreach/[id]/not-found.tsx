import Link from 'next/link';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

export default function OutreachNotFound() {
  return (
    <EmptyState
      icon={Send}
      title="We couldn’t find that draft"
      description="It may have been deleted, or the link is wrong. Go back to Outreach to pick another one."
      action={
        <Button asChild variant="secondary">
          <Link href="/outreach">Back to Outreach</Link>
        </Button>
      }
    />
  );
}
