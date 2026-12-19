import type { EnrichmentView, ContextSection } from '@/lib/enrichment-view';
import { Section } from './ProfileSections';

function Source({ s }: { s: ContextSection }) {
  return s.source ? <p className="text-xs text-gray-600 mt-3">Source: {s.source}</p> : null;
}

function Lines({ s }: { s: ContextSection }) {
  return (
    <ul className="divide-y divide-gray-200">
      {s.lines.map((l, i) => (
        <li key={i} className="py-2 text-sm text-gray-800">{l}</li>
      ))}
    </ul>
  );
}

export function HospitalsSection({ s }: { s: ContextSection }) {
  return (
    <Section id="hospitals-title" title="Hospitals">
      {s.state === 'found' ? <Lines s={s} /> : <p className="text-sm text-gray-700">{s.lines[0]}</p>}
      <Source s={s} />
    </Section>
  );
}

export function MedicareSection({ s }: { s: ContextSection }) {
  return (
    <Section id="medicare-title" title="Medicare patients">
      {s.state === 'found' && s.rows ? (
        <>
          <dl className="divide-y divide-gray-200">
            {s.rows.map((r) => (
              <div key={r.label} className="py-2 text-sm sm:grid sm:grid-cols-[16rem_1fr] sm:gap-4">
                <dt className="text-gray-700">{r.label}</dt>
                <dd className="text-gray-900 font-semibold">{r.value}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-gray-600 mt-2">{s.lines[s.lines.length - 1]}</p>
        </>
      ) : (
        <p className="text-sm text-gray-700">{s.lines[0]}</p>
      )}
      <Source s={s} />
    </Section>
  );
}

export function EnrollmentSection({ s }: { s: ContextSection }) {
  return (
    <Section id="enrollment-title" title="Medicare enrollment">
      {s.rows ? (
        <dl className="divide-y divide-gray-200">
          {s.rows.map((r) => (
            <div key={r.label} className="py-2 text-sm sm:grid sm:grid-cols-[16rem_1fr] sm:gap-4">
              <dt className="text-gray-700">{r.label}</dt>
              <dd className="text-gray-900">
                {r.items ? (
                  <ul className="space-y-0.5">
                    {r.items.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                ) : (
                  r.value
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-gray-700">{s.lines[0]}</p>
      )}
      <Source s={s} />
    </Section>
  );
}

export function AreaSection({ s }: { s: ContextSection }) {
  return (
    <Section id="area-title" title="Area">
      {s.state === 'found' ? <Lines s={s} /> : <p className="text-sm text-gray-700">{s.lines[0]}</p>}
      <Source s={s} />
    </Section>
  );
}

export function HospitalFactsSection({ s }: { s: ContextSection }) {
  return (
    <Section id="hospital-facts-title" title="Hospital facts">
      {s.state === 'found' && s.facts ? (
        <ul className="divide-y divide-gray-200">
          {s.facts.map((f, i) => (
            <li key={i} className="py-3 text-sm text-gray-800">
              <span className="block font-semibold text-gray-900">{f.head}</span>
              {f.owners.map((g) => (
                <div key={g.label} className="mt-2">
                  <span className="block text-xs font-semibold text-gray-700">{g.label}</span>
                  <ul className="mt-1 space-y-0.5">
                    {g.items.map((item, k) => (
                      <li key={k}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {f.missing && <span className="block mt-2">{f.missing}</span>}
              {f.individuals && <span className="block mt-2 text-gray-700">{f.individuals}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-700">{s.lines[0]}</p>
      )}
      <Source s={s} />
    </Section>
  );
}

/** Context sections in page order. Renders nothing when enrichment is off. */
export default function ContextSections({ view, individual }: { view: EnrichmentView | null; individual: boolean }) {
  if (!view) return null;
  return (
    <>
      {individual ? (
        <>
          <HospitalsSection s={view.hospitals} />
          <EnrollmentSection s={view.enrollment} />
          {view.medicare && <MedicareSection s={view.medicare} />}
          <AreaSection s={view.area} />
        </>
      ) : (
        <>
          <EnrollmentSection s={view.enrollment} />
          {view.hospital_facts && <HospitalFactsSection s={view.hospital_facts} />}
          <AreaSection s={view.area} />
        </>
      )}
    </>
  );
}

/** Nav entries for the Context group; empty when enrichment is off. */
export function contextNav(view: EnrichmentView | null, individual: boolean): { id: string; label: string }[] {
  if (!view) return [];
  if (individual) {
    return [
      { id: 'hospitals-title', label: 'Hospitals' },
      { id: 'enrollment-title', label: 'Medicare enrollment' },
      ...(view.medicare ? [{ id: 'medicare-title', label: 'Medicare patients' }] : []),
      { id: 'area-title', label: 'Area' },
    ];
  }
  return [
    { id: 'enrollment-title', label: 'Medicare enrollment' },
    ...(view.hospital_facts ? [{ id: 'hospital-facts-title', label: 'Hospital facts' }] : []),
    { id: 'area-title', label: 'Area' },
  ];
}
