'use client';

// D3 stays out of SSR, matching every other chart in this codebase. Next 15
// allows `ssr: false` only in a client component, so the page (a server
// component) imports these wrappers instead of calling next/dynamic itself.
import dynamic from 'next/dynamic';

export const ConnectivityGraph = dynamic(
  () => import('@/components/charts/ConnectivityGraph'),
  { ssr: false, loading: () => <div className="h-[560px] border border-gray-200 bg-white" /> },
);

export const StateGeoMap = dynamic(
  () => import('@/components/charts/StateGeoMap'),
  { ssr: false, loading: () => <div className="h-[560px] border border-gray-200 bg-white" /> },
);
