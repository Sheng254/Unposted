import Link from 'next/link';
import { Building2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

export default function CompanyNotFound() {
  return (
    <EmptyState
      icon={Building2}
      title="We couldn’t find that company"
      description="It may have been removed, or the link is wrong. Go back to your list to pick another one."
      action={
        <Button asChild variant="secondary">
          <Link href="/companies">Back to Companies</Link>
        </Button>
      }
    />
  );
}
