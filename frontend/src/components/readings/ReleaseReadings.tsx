import {
  changeFromPrevious,
  changeLabel,
  formatCount,
  formatReadingValue,
  getReading,
  readingDetail,
  statusLabel,
  thresholdLabel,
  type DirectoryReadings,
  type Reading,
  type RuleInfo,
} from '@/lib/directory-readings';
import { NOT_MEASURED_STYLE, NotMeasured, RuleTitle, ruleNote } from './ReadingsTable';

/**
 * Every rule's reading for one release: value, numerator, denominator, status,
 * threshold, the change from the previous release, and the rule's detail.
 * Props only: the page loads the data.
 */

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-gray-200 pt-1.5">
      <dt className="text-[11px] uppercase tracking-wide text-gray-500">{label}</dt>
      <dd className="m-0 mt-0.5 text-sm text-ink [font-variant-numeric:tabular-nums]">{children}</dd>
    </div>
  );
}

/** A numerator or denominator; withheld with the value when the row is not trusted. */
function countField(reading: Reading, n: number | null): string {
  if (n === null) return 'none';
  return reading.trusted ? formatCount(n) : 'withheld';
}

function RuleReading({ data, rule, release }: { data: DirectoryReadings; rule: RuleInfo; release: string }) {
  const reading = getReading(data, rule.ruleId, release);
  const change = changeFromPrevious(data, rule.ruleId, release);
  // Untrusted rows show no detail: an error row's detail is an exception message.
  const sections = readingDetail(reading);
  // The shown reading's own threshold; the newest row's only when nothing was measured.
  const threshold = reading ? thresholdLabel(reading.threshold, rule.display) : rule.thresholdLabel;

  return (
    <article id={rule.ruleId} className="border-t border-gray-300 py-6">
      <h2 className="m-0 font-serif text-xl font-normal text-ink">
        <RuleTitle rule={rule} />
      </h2>
      <p className="m-0 mt-1 text-xs text-gray-600">{ruleNote(rule, threshold)}</p>
      <p className="m-0 mt-1 text-xs text-gray-500">
        <span className="font-mono">{rule.ruleId}</span>
        {reading ? `, rule version ${reading.ruleVersion}` : ''}
        {rule.hypotheses.length ? `. Hypotheses ${rule.hypotheses.join(', ')}.` : '.'}
      </p>

      {!reading ? (
        <div className="mt-4 rounded-sm border border-gray-200 px-3 py-3" style={NOT_MEASURED_STYLE}>
          <NotMeasured label="Not measured in this release" />
        </div>
      ) : (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
            <Field label="Value">
              <span className={reading.trusted ? 'font-semibold' : 'text-signal'}>
                {formatReadingValue(rule, reading)}
              </span>
            </Field>
            <Field label="Numerator">{countField(reading, reading.numerator)}</Field>
            <Field label="Denominator">{countField(reading, reading.denominator)}</Field>
            <Field label="Status">
              <span className={reading.status === 'fail' ? 'font-semibold text-signal' : undefined}>
                {statusLabel(reading.status)}
              </span>
            </Field>
            <Field label="Threshold">
              {reading.threshold ? (
                <>
                  {threshold}
                  {reading.threshold.source_text ? (
                    <span className="mt-0.5 block text-xs text-gray-600">
                      Registered as: {reading.threshold.source_text}
                    </span>
                  ) : null}
                </>
              ) : (
                'None. Recorded each release.'
              )}
            </Field>
            <Field label="Change">{changeLabel(rule, change)}</Field>
          </dl>

          {sections.length > 0 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-sm text-primary-600">Detail the rule reports</summary>
              <div className="mt-2 space-y-3">
                {sections.map((s, i) => (
                  <div key={i}>
                    {s.heading && <p className="m-0 text-xs font-semibold text-gray-600">{s.heading}</p>}
                    <dl className="m-0 mt-1 grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-2">
                      {s.items.map((it, j) => (
                        <div key={j} className="flex justify-between gap-3 border-b border-gray-100 py-0.5">
                          <dt className="font-mono text-xs text-gray-600 [overflow-wrap:anywhere]">{it.key}</dt>
                          <dd className="m-0 font-mono text-xs text-ink [font-variant-numeric:tabular-nums]">
                            {it.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </article>
  );
}

export default function ReleaseReadings({ data, release }: { data: DirectoryReadings; release: string }) {
  return (
    <div>
      {data.rules.map((rule) => (
        <RuleReading key={rule.ruleId} data={data} rule={rule} release={release} />
      ))}
    </div>
  );
}
