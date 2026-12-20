import type { Metadata } from 'next';
import Navbar from '@/components/Navbar';
import ProviderRecordView from '@/components/provider/ProviderRecordView';
import { loadProfile, RefusedView } from './load';

// Live reads (CMS, NPPES) and a rate limit per visitor: never static, never indexed.
export const dynamic = 'force-dynamic';

// Static on purpose: generateMetadata would otherwise build the profile a
// second time and could do it ahead of the rate limit.
export const metadata: Metadata = {
  title: 'Provider profile: AINPI',
  robots: { index: false, follow: false },
};

export default async function ProviderPage(props: { params: Promise<{ npi: string }> }) {
  const params = await props.params;
  const loaded = await loadProfile(params.npi, '/provider');
  if ('refused' in loaded) return <RefusedView {...loaded.refused} />;
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <ProviderRecordView profile={loaded.profile} variant="page" />
      </main>
    </div>
  );
}
