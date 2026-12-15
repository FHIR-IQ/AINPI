import { safeHttpsUrl } from '@/lib/provider-view';

/** Fields the CMS page shows that its public data does not carry (spec "Parity gap"). */
export default function ParityNote({ gaps, cmsPageUrl }: { gaps: string[]; cmsPageUrl: string }) {
  if (gaps.length === 0) return null;
  const href = safeHttpsUrl(cmsPageUrl);
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="parity-title">
      <h2 id="parity-title" className="eyebrow border-b border-gray-300 pb-2 mb-4 block">
        What this page cannot show
      </h2>
      <p className="text-sm text-gray-800 mb-2">CMS&apos;s site shows this from data it does not publish:</p>
      <ul className="list-disc pl-5 text-sm text-gray-800 mb-3">
        {gaps.map((g) => (
          <li key={g}>{g.split(':')[0]}</li>
        ))}
      </ul>
      {href && (
        <p className="text-sm">
          <a href={href} className="underline" target="_blank" rel="noopener noreferrer">
            Open this NPI on the CMS site
          </a>
        </p>
      )}
    </section>
  );
}
