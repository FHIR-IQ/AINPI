import { AUTHOR } from '@/data/author';
import { outcomeShares, type Outcomes, type PlanComparisonData, type PlanReading } from '@/lib/plan-comparison';

const n = (v: number) => v.toLocaleString('en-US');
const LINK = 'text-primary-600 hover:underline';

function dates(p: PlanReading): string {
  if (!p.files_dated_from || !p.files_dated_to) return 'The files carry no date';
  return p.files_dated_from === p.files_dated_to
    ? `Files dated ${p.files_dated_from}`
    : `Files dated ${p.files_dated_from} to ${p.files_dated_to}`;
}

function FieldRow({ label, outcomes }: { label: string; outcomes: Outcomes }) {
  const s = outcomeShares(outcomes);
  return (
    <tr className="border-t border-gray-200 align-top">
      <th scope="row" className="py-2 pr-4 text-left font-normal text-ink">{label}</th>
      {s.comparable === 0 ? (
        <td colSpan={2} className="py-2 pr-4 text-gray-700">No clinician could be compared</td>
      ) : (
        <>
          <td className="py-2 pr-4 tabular-nums">
            {n(outcomes.in_common)} <span className="text-gray-600">({s.inCommon})</span>
          </td>
          <td className="py-2 pr-4 tabular-nums">
            {n(outcomes.none_in_common)} <span className="text-gray-600">({s.none})</span>
          </td>
        </>
      )}
      <td className="py-2 pr-4 tabular-nums">{n(s.comparable)}</td>
      <td className="py-2 tabular-nums text-gray-600">{n(outcomes.not_comparable)}</td>
    </tr>
  );
}

function Plan({ plan, release }: { plan: PlanReading; release: string }) {
  return (
    <section id={plan.slug} className="mt-10 border-t border-ink/20 pt-6">
      <h2 className="m-0 font-serif text-2xl font-normal text-ink">{plan.name}</h2>
      <p className="m-0 mt-1 text-sm text-gray-700">
        {dates(plan)}. {plan.contracts.length === 1 ? 'Contract' : 'Contracts'} read: {plan.contracts.join(', ')}.
      </p>
      <dl className="m-0 mt-4 grid gap-4 sm:grid-cols-3">
        {[
          [n(plan.clinicians), 'distinct clinician NPIs in the plan\u2019s files'],
          [n(plan.not_in_cms), `of them not listed as a practitioner in the CMS release of ${release}`],
          [n(plan.with_cms_org_role), 'of them with an active role at an organization in the CMS release'],
        ].map(([value, label]) => (
          <div key={label} className="flex flex-col-reverse justify-end rounded-[3px] border border-ink/15 bg-white p-4">
            <dt className="stat-label">{label}</dt>
            <dd className="stat-value m-0">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5 overflow-x-auto">
        <table className="min-w-full border-collapse text-sm">
          <caption className="sr-only">{plan.name}: practice ZIP codes and phone numbers beside CMS</caption>
          <thead>
            <tr className="text-left text-xs text-gray-600">
              <th scope="col" className="py-1 pr-4 font-semibold">Field</th>
              <th scope="col" className="py-1 pr-4 font-semibold">At least one in common</th>
              <th scope="col" className="py-1 pr-4 font-semibold">None in common</th>
              <th scope="col" className="py-1 pr-4 font-semibold">Clinicians compared</th>
              <th scope="col" className="py-1 font-semibold">Not comparable</th>
            </tr>
          </thead>
          <tbody>
            <FieldRow label="Practice ZIP code" outcomes={plan.zip} />
            <FieldRow label="Phone number" outcomes={plan.phone} />
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function PlanComparison({ data }: { data: PlanComparisonData }) {
  return (
    <div>
      <div className="measure mt-6 space-y-3 text-sm text-gray-700">
        <p className="m-0">
          A difference does not show which side is wrong. The plan may be more recent than CMS, or CMS more recent than
          the plan. A clinician may also work at several places, with each file listing some of them.
        </p>
        <p className="m-0">
          Percentages are shares of the clinicians compared. Not comparable means we found no usable value for that
          clinician on one side. For ZIP codes that is often because CMS lists no active role at an organization. It counts neither as a match nor as
          a difference.
        </p>
      </div>

      {data.plans.map((p) => (
        <Plan key={p.slug} plan={p} release={data.release} />
      ))}

      <section id="corrections" className="measure mt-12 space-y-3 text-sm text-gray-700">
        <h2 className="m-0 font-serif text-xl font-normal text-ink">Corrections</h2>
        <p className="m-0">
          If you work for a plan listed here and a count looks wrong, write to{' '}
          <a href={`mailto:${AUTHOR.links.email}`} className={LINK}>{AUTHOR.links.email}</a> or{' '}
          <a href="https://github.com/FHIR-IQ/AINPI/issues/new/choose" className={LINK}>open an issue</a>. We will check
          it against the values we extracted and your current files, and post any correction here with its date.
        </p>
      </section>
    </div>
  );
}
