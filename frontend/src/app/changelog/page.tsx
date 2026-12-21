import type { Metadata } from 'next';
import MarkdownPage from '@/components/MarkdownPage';
import { loadMarkdown } from '@/lib/load-markdown';

export const dynamic = 'force-static';

const DOC_PATH = 'docs/changelog.md';
const GITHUB_URL = `https://github.com/FHIR-IQ/AINPI/blob/main/${DOC_PATH}`;
const DESCRIPTION =
  'Dated list of changes to AINPI: pages, API routes, MCP tools, published data and the release archive, one line per change with a link.';

export const metadata: Metadata = {
  title: 'Changelog',
  description: DESCRIPTION,
  alternates: { canonical: 'https://ainpi.dev/changelog' },
  openGraph: {
    title: 'Changelog | AINPI',
    description: DESCRIPTION,
    url: 'https://ainpi.dev/changelog',
    type: 'article',
  },
};

export default function ChangelogPage() {
  return <MarkdownPage doc={loadMarkdown(DOC_PATH, 'Changelog')} sourceHref={GITHUB_URL} />;
}
