import { Button } from '@/components/ui/button';
import { CardFooter } from '@/components/ui/card';

/** Card footer with a Save button. */
export function SaveFooter({ pending, dirty = true }: { pending: boolean; dirty?: boolean }) {
  return (
    <CardFooter>
      <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
        Save
      </Button>
    </CardFooter>
  );
}
