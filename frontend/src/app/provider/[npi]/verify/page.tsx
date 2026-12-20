import type { Metadata } from 'next';
import Navbar from '@/components/Navbar';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { loadProfile, RefusedView } from '../load';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Provider verify sheet: AINPI',
  robots: { index: false, follow: false },
};

/** Printable record check plus the full record, stamped with the time it was checked. */
export default async function VerifySheetPage(props: { params: Promise<{ npi: string }> }) {
  const params = await props.params;
  const loaded = await loadProfile(params.npi, '/provider/verify');
  if ('refused' in loaded) return <RefusedView {...loaded.refused} />;
  return (
    <div className="min-h-screen bg-paper print:bg-white">
      <div className="print:hidden">
        <Navbar />
      </div>
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-10 print:py-0 print:max-w-none">
        <ProviderRecordView profile={loaded.profile} variant="sheet" />
      </main>
    </div>
  );
}
