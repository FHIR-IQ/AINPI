import type { ProviderProfile } from '@/lib/provider-profile';
import type { ProfileView } from '@/lib/provider-view';
import { FIELD_LABEL, fieldChecklist, STATE_TEXT, whereLinks, type FieldState } from '@/lib/field-checklist';
import NoBreakDates from '@/components/NoBreakDates';

// Words carry the state; the dashed rule marks "could not be checked" so it never reads as a clean result.
const STATE_TONE: Record<FieldState, string> = {
  on_record: 'text-gray-900',
  missing: 'text-gray-900 font-semibold',
  not_checked: 'text-gray-700 border-b border-dashed border-gray-500',
  not_linked: 'text-gray-900',
  listed_inactive: 'text-gray-900',
};

/**
 * The fields a directory user looks for, one row each: on the record, missing,
 * listed but not usable, or could not be checked, and where to add one. A table with
 * headers; no meter, count or rating.
 */
export default function FieldChecklist({ profile, view }: { profile: ProviderProfile; view: ProfileView }) {
  const rows = fieldChecklist(profile, view);
  if (!rows.length) return null;
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6" aria-labelledby="checklist-title">
      <h2 id="checklist-title" className="eyebrow scroll-mt-20 border-b border-gray-300 pb-2 mb-4 block">
        Field checklist
      </h2>
      <p className="text-xs text-gray-600 mb-3">
        What a directory user looks for, and whether the sources this page read hold it. Missing means every source that
        could hold the field was read and none does.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left border-collapse">
          <caption className="sr-only">Field checklist: status of each field, and where to add it</caption>
          <thead>
            <tr className="border-b border-gray-300 text-xs text-gray-700">
              <th scope="col" className="py-2 pr-4 font-semibold">Field</th>
              <th scope="col" className="py-2 pr-4 font-semibold">Status</th>
              <th scope="col" className="py-2 font-semibold">Where to add it</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {rows.map((r) => {
              const where = whereLinks(r);
              return (
                <tr key={r.field} className="align-top print:break-inside-avoid">
                  <th scope="row" className="py-2 pr-4 font-semibold text-gray-900">
                    {FIELD_LABEL[r.field]}
                  </th>
                  <td className="py-2 pr-4 text-gray-800">
                    <span className={STATE_TONE[r.state]}>{STATE_TEXT[r.state]}</span>
                    {r.value && (
                      <span className="block text-gray-700 break-words">
                        <NoBreakDates text={r.value} />
                      </span>
                    )}
                    {r.note && <span className="block text-xs text-gray-600">{r.note}</span>}
                  </td>
                  <td className="py-2 text-gray-800">
                    {r.where_text ? (
                      <span className="text-gray-800">{r.where_text}</span>
                    ) : where.length === 0 ? (
                      <span className="text-gray-500">
                        <span aria-hidden="true">·</span>
                        <span className="sr-only">Nothing to add</span>
                      </span>
                    ) : (
                      where.map((w, i) => (
                        <span key={w.label}>
                          {i > 0 ? '; ' : ''}
                          {w.url ? (
                            <a href={w.url} className="underline" target="_blank" rel="noopener noreferrer">
                              {w.label}
                            </a>
                          ) : (
                            w.label
                          )}
                        </span>
                      ))
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
