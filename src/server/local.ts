import 'server-only';
import { headers } from 'next/headers';
import { isLocalMode } from '@/lib/local-mode';

/** Whether this request is in local mode (one account, no sign-in). */
export async function localModeNow(): Promise<boolean> {
  return isLocalMode((await headers()).get('host'));
}
