import 'server-only';
import { adminSql } from '../db/client';
import type { SignalKind, SignalSource } from '@/lib/database.types';

export interface PublicSignal {
  id: string;
  title: string;
  url: string;
  kind: SignalKind;
  source: SignalSource;
  publishedAt: string;
  companyName: string;
}

/** Latest real signals for the landing page. Public metadata only (headline, source link, company name). */
export async function getRecentPublicSignals(limit = 6): Promise<PublicSignal[]> {
  try {
    return await adminSql.many<PublicSignal>(
      `select s.id, s.title, s.url, s.kind, s.source, s.published_at as "publishedAt", c.name as "companyName"
         from signals s join companies c on c.id = s.company_id
        order by s.published_at desc
        limit $1`,
      [limit],
    );
  } catch (err) {
    console.error('[landing] could not load recent signals', err);
    return [];
  }
}
