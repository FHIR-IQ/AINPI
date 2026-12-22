/**
 * Public read of the partner list on /partners: organization name and type of
 * applications that were approved and whose submitter asked to be listed.
 * Nothing else is ever selected, so contact details cannot reach the page.
 * [] on any database error (for example before the table exists).
 */
import { prisma } from '@/lib/prisma';

export interface PublicPartner {
  organization: string;
  orgType: string;
}

export async function listPublicPartners(): Promise<PublicPartner[]> {
  try {
    const rows = await prisma.partnerApplication.findMany({
      where: { status: 'approved', listPublicly: true },
      select: { organization: true, orgType: true },
      orderBy: { reviewedAt: 'asc' },
    });
    const seen = new Set<string>();
    return rows.filter((r) => {
      const k = r.organization.trim().toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  } catch (err) {
    console.error('[partners] public list unavailable:', (err as { code?: string } | null)?.code ?? 'unknown');
    return [];
  }
}
