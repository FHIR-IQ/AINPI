/**
 * Renders text with each ISO date (2026-12-15) kept on one line. A browser may
 * otherwise break a date at its hyphens. The text content is unchanged.
 */
export default function NoBreakDates({ text }: { text: string }) {
  const parts = text.split(/(\d{4}-\d{2}-\d{2})/);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="whitespace-nowrap">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}
