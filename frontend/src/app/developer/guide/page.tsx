import type { Metadata } from 'next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Navbar from '@/components/Navbar';
import { headingId } from '@/lib/heading-id';
import { loadMarkdown } from '@/lib/load-markdown';

export const dynamic = 'force-static';

const TITLE = 'Working with the CMS provider directory';
const DESCRIPTION =
  'A guide for people and AI agents: what each record means, queries to copy, current data problems, other data sets to combine, and tools to use. Independent work, not endorsed by CMS.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, url: 'https://ainpi.dev/developer/guide', type: 'article' },
};

export default function GuidePage() {
  const doc = loadMarkdown('docs/npd-developer-guide.md', TITLE);
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <article className="prose prose-slate max-w-none prose-headings:font-serif prose-headings:font-normal prose-a:text-primary-700 prose-table:text-sm prose-code:break-words prose-code:before:content-none prose-code:after:content-none">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              h2: ({ children }) => <h2 id={headingId(children)} className="scroll-mt-20">{children}</h2>,
              h3: ({ children }) => <h3 id={headingId(children)} className="scroll-mt-20">{children}</h3>,
              table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
            }}
          >
            {doc.body}
          </ReactMarkdown>
        </article>
      </main>
    </div>
  );
}
