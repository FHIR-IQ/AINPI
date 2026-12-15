import type { CrossCheck, NppesDetail } from '@/lib/nppes-crosscheck';

/**
 * Directory profile vs the live NPPES record. Shows what each source says
 * side by side and names the disagreement; it does not decide which is
 * right beyond saying what NPPES itself labels a former name.
 */

const NAME_VERDICT: Record<CrossCheck['name']['verdict'], { label: string; tone: string }> = {
  match: { label: 'Matches NPPES', tone: 'bg-green-100 text-green-800' },
  former_name: { label: 'Directory shows a former name', tone: 'bg-red-100 text-red-800' },
  other_name: { label: 'Directory shows another NPPES name', tone: 'bg-amber-100 text-amber-900' },
  differs: { label: 'Differs from NPPES', tone: 'bg-amber-100 text-amber-900' },
  not_in_nppes: { label: 'Not found in NPPES', tone: 'bg-amber-100 text-amber-900' },
  not_checked: { label: 'NPPES not checked', tone: 'bg-gray-100 text-gray-700' },
};

const LISTED: Record<'listed' | 'not_listed' | 'not_checked', { label: string; tone: string }> = {
  listed: { label: 'Listed in the directory', tone: 'bg-green-100 text-green-800' },
  not_listed: { label: 'Not among the directory addresses', tone: 'bg-amber-100 text-amber-900' },
  not_checked: { label: 'Not checked', tone: 'bg-gray-100 text-gray-700' },
};

const TAX_LISTED: Record<'listed' | 'not_listed' | 'not_checked', { label: string; tone: string }> = {
  listed: { label: 'In the directory record', tone: 'bg-green-100 text-green-800' },
  not_listed: { label: 'Not in the directory record', tone: 'bg-amber-100 text-amber-900' },
  not_checked: { label: 'Not checked', tone: 'bg-gray-100 text-gray-700' },
};

function Chip({ label, tone }: { label: string; tone: string }) {
  return <span className={`inline-block px-2 py-0.5 text-xs font-medium rounded-sm ${tone}`}>{label}</span>;
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export default function NppesCrossCheck({ check, nppes }: { check: CrossCheck; nppes: NppesDetail }) {
  const n = check.name;
  const currentIdx = n.directory_names.findIndex((d) => d.is_nppes_current);
  const loc = check.practice_location;
  const tax = check.taxonomy;

  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="nppes-check-title">
      <h2 id="nppes-check-title" className="eyebrow border-b border-gray-300 pb-2 mb-4 block">
        Cross-check against NPPES
      </h2>

      {!nppes.checked && (
        <p className="text-sm text-gray-700 mb-4">
          The NPPES registry did not answer, so nothing below was compared. Check the{' '}
          <a href={nppes.page_url} className="underline" target="_blank" rel="noopener noreferrer">
            NPPES record
          </a>{' '}
          directly.
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wider text-gray-500 border-b border-gray-200">
              <th className="py-2 pr-4 font-medium">Field</th>
              <th className="py-2 pr-4 font-medium">Directory (CMS NDH)</th>
              <th className="py-2 pr-4 font-medium">NPPES (live)</th>
              <th className="py-2 font-medium">Result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 align-top">
            <tr>
              <td className="py-3 pr-4 text-gray-500">Name</td>
              <td className="py-3 pr-4">{n.directory_shown || '-'}</td>
              <td className="py-3 pr-4">
                {n.nppes_current ?? '-'}
                {n.nppes_other.map((o) => (
                  <span key={o.name + (o.type ?? '')} className="block text-xs text-gray-500">
                    {o.type ?? 'Other name'}: {o.name}
                  </span>
                ))}
              </td>
              <td className="py-3">
                <Chip {...NAME_VERDICT[n.verdict]} />
              </td>
            </tr>
            <tr>
              <td className="py-3 pr-4 text-gray-500">Practice location</td>
              <td className="py-3 pr-4">{loc.directory_address_count} addresses on file</td>
              <td className="py-3 pr-4">
                {loc.nppes
                  ? [loc.nppes.line, loc.nppes.city, loc.nppes.state, loc.nppes.postal_code?.slice(0, 5)]
                      .filter(Boolean)
                      .join(', ')
                  : '-'}
              </td>
              <td className="py-3">
                <Chip {...LISTED[loc.verdict]} />
              </td>
            </tr>
            <tr>
              <td className="py-3 pr-4 text-gray-500">Primary taxonomy</td>
              <td className="py-3 pr-4 font-mono text-xs">{tax.directory_codes.join(', ') || '-'}</td>
              <td className="py-3 pr-4">
                {tax.nppes_primary ? (
                  <>
                    <span className="font-mono text-xs">{tax.nppes_primary.code}</span>{' '}
                    {tax.nppes_primary.desc}
                  </>
                ) : (
                  '-'
                )}
              </td>
              <td className="py-3">
                <Chip {...TAX_LISTED[tax.verdict]} />
              </td>
            </tr>
            <tr>
              <td className="py-3 pr-4 text-gray-500">Last updated</td>
              <td className="py-3 pr-4">
                {check.directory_last_updated?.slice(0, 10) ?? '-'}
                <span className="block text-xs text-gray-500">by CMS, in this release</span>
              </td>
              <td className="py-3 pr-4">
                {check.nppes_last_updated ?? '-'}
                <span className="block text-xs text-gray-500">by the provider</span>
              </td>
              <td className="py-3" />
            </tr>
          </tbody>
        </table>
      </div>

      {n.directory_names.length > 1 && (
        <div className="mt-5">
          <p className="text-sm text-gray-500 mb-2">
            Every name in the directory record ({n.directory_names.length}, in the order CMS lists them)
          </p>
          <ol className="text-sm space-y-1">
            {n.directory_names.map((d, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-2">
                <span className="font-mono text-xs text-gray-400 w-5">{i + 1}.</span>
                <span>{d.name || '(no name)'}</span>
                <span className="text-xs text-gray-500">
                  {d.use ?? 'no use code'}
                  {d.since ? `, since ${d.since}` : ''}
                </span>
                {d.is_nppes_current && <Chip label="NPPES current name" tone="bg-green-100 text-green-800" />}
              </li>
            ))}
          </ol>
        </div>
      )}

      {n.verdict === 'other_name' && (
        <div className="mt-5 text-sm text-gray-700 bg-amber-50 border border-amber-200 p-4">
          <p>
            NPPES lists <strong>{n.directory_shown}</strong> among the provider&apos;s other names
            {n.matched_other_type ? ` (${n.matched_other_type})` : ''}{' '}
            and <strong>{n.nppes_current}</strong> as the current legal name. An other name is not necessarily a former
            one.
          </p>
        </div>
      )}

      {n.verdict === 'former_name' && (
        <div className="mt-5 text-sm text-gray-700 bg-amber-50 border border-amber-200 p-4 space-y-2">
          <p>
            NPPES lists <strong>{n.directory_shown}</strong> as a former name and{' '}
            <strong>{n.nppes_current}</strong> as the current one.
            {n.directory_also_lists_current && currentIdx >= 0 && (
              <>
                {' '}
                The directory record does carry {n.nppes_current}, as the {ordinal(currentIdx + 1)} of its{' '}
                {n.directory_names.length} names. AINPI shows the first name the record marks official, and in this
                record that is the former name, so the order comes from the CMS record, not from AINPI.
              </>
            )}
          </p>
          <p>
            A correct NPPES record does not guarantee a correct directory record: CMS assembles the directory from
            more than one source. See the{' '}
            <a href="/insights" className="underline">
              provenance analysis
            </a>
            .
          </p>
        </div>
      )}
    </section>
  );
}
