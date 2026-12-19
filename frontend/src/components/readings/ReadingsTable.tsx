import Link from 'next/link';
import {
  findingHref,
  formatCount,
  formatReadingValue,
  getReading,
  releaseHref,
  statusLabel,
  type DirectoryReadings,
  type Reading,
  type RuleInfo,
} from '@/lib/directory-readings';

/**
 * Rules down, releases across. Props only: the page loads the data.
 *
 * A missing cell is hatched and says "Not measured" in words, so it can never
 * be read as a zero or confused with a measured value, in colour or greyscale.
 */

export const NOT_MEASURED_STYLE = {
  backgroundImage:
    'repeating-linear-gradient(135deg, transparent 0 5px, rgba(23,19,16,0.08) 5px 6px)',
};

export function RuleTitle({ rule }: { rule: RuleInfo }) {
  return rule.finding ? (
    <Link href={findingHref(rule.finding.slug)} className="text-primary-600 hover:underline">
      {rule.title}
    </Link>
  ) : (
    <span>{rule.title}</span>
  );
}

/** A sentence a row needs so its value reads right across columns. */
const RULE_NOTES: Record<string, string> = {
  'unresolved-references':
    'The value is the lowest of the three referring types; the release page names which.',
};

/**
 * The row's expectation and note. `label` defaults to the newest row's
 * threshold; a release page passes the threshold of the reading it shows.
 */
export function ruleNote(rule: RuleInfo, label: string | null = rule.thresholdLabel): string {
  const expectation = rule.isControl
    ? `Control on AINPI's own read of the file. Expected: ${label ?? 'see rule'}.`
    : label
      ? `Expected: ${label}.`
      : 'No threshold. Recorded each release.';
  const extra = RULE_NOTES[rule.ruleId] ? ` ${RULE_NOTES[rule.ruleId]}` : '';
  return expectation + extra;
}

export function RuleLabel({ rule }: { rule: RuleInfo }) {
  return (
    <>
      <RuleTitle rule={rule} />
      <span className="mt-1 block font-mono text-[11px] text-gray-500">{rule.ruleId}</span>
      <span className="mt-1 block text-xs text-gray-600">{ruleNote(rule)}</span>
    </>
  );
}

export function NotMeasured({ label = 'Not measured' }: { label?: string }) {
  return (
    <span data-testid="not-measured" className="text-xs italic text-gray-600">
      {label}
    </span>
  );
}

function CellBody({ rule, reading }: { rule: RuleInfo; reading: Reading }) {
  if (!reading.trusted) {
    return (
      <span className="text-xs text-signal">
        {statusLabel(reading.status)}
      </span>
    );
  }
  const showStatus = reading.threshold !== null && (reading.status === 'pass' || reading.status === 'fail');
  return (
    <>
      <span className="block font-semibold text-ink [font-variant-numeric:tabular-nums]">
        {formatReadingValue(rule, reading)}
      </span>
      {rule.display !== 'presence' && (
        <span className="block font-mono text-[11px] text-gray-500 [font-variant-numeric:tabular-nums]">
          {rule.display === 'count'
            ? `of ${formatCount(reading.denominator as number)}`
            : `${formatCount(reading.numerator as number)} / ${formatCount(reading.denominator as number)}`}
        </span>
      )}
      {showStatus && (
        <span
          className={`mt-1 block text-[11px] font-semibold uppercase tracking-wide ${
            reading.status === 'fail' ? 'text-signal' : 'text-gray-600'
          }`}
        >
          {statusLabel(reading.status)}
        </span>
      )}
    </>
  );
}

export function ReadingCell({ rule, reading }: { rule: RuleInfo; reading: Reading | null }) {
  if (!reading) {
    return (
      <td className="border-t border-gray-200 px-3 py-3 align-top" style={NOT_MEASURED_STYLE}>
        <NotMeasured />
      </td>
    );
  }
  return (
    <td className="border-t border-gray-200 px-3 py-3 text-right align-top">
      <CellBody rule={rule} reading={reading} />
    </td>
  );
}

export default function ReadingsTable({ data }: { data: DirectoryReadings }) {
  return (
    <div className="overflow-x-auto border-y border-gray-300">
      <table className="min-w-full border-collapse text-sm">
        <caption className="sr-only">
          Directory Readings: one row per rule, one column per archived release of the CMS
          National Provider Directory.
        </caption>
        <thead>
          <tr>
            <th
              scope="col"
              className="sticky left-0 z-10 bg-paper px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500"
            >
              Rule
            </th>
            {data.releases.map((r) => (
              <th
                key={r.release}
                scope="col"
                className="whitespace-nowrap px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-gray-500"
              >
                <Link href={releaseHref(r.release)} className="text-primary-600 hover:underline">
                  {r.release}
                </Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rules.map((rule) => (
            <tr key={rule.ruleId}>
              <th
                scope="row"
                className="sticky left-0 z-10 min-w-[15rem] max-w-[20rem] border-t border-gray-200 bg-paper px-3 py-3 text-left align-top font-normal text-ink"
              >
                <RuleLabel rule={rule} />
              </th>
              {data.releases.map((r) => (
                <ReadingCell
                  key={r.release}
                  rule={rule}
                  reading={getReading(data, rule.ruleId, r.release)}
                />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
