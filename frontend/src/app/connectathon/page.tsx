import type { Metadata } from 'next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Navbar from '@/components/Navbar';
import { loadMarkdown } from '@/lib/load-markdown';

/**
 * /connectathon: how to take part in the NPD connectathon's Endpoint Feedback
 * track with the npd-endpoint-feedback agent skill. The text is
 * docs/connectathon/README.md, so GitHub and the site carry one copy; the page
 * adds the walkthrough video above it and drops the README's pointer back to
 * this page.
 */
export const dynamic = 'force-static';

const DOC_PATH = 'docs/connectathon/README.md';
const GITHUB_URL = `https://github.com/FHIR-IQ/AINPI/blob/main/${DOC_PATH}`;
const VIDEO = '/connectathon/npd-endpoint-feedback-walkthrough.mp4';
const POSTER = '/connectathon/npd-endpoint-feedback-walkthrough.jpg';
const DESCRIPTION =
  'Take part in the NPD connectathon Endpoint Feedback track from Claude Code or another AI agent, without Postman: install the npd-endpoint-feedback skill and watch a one-minute walkthrough. Independent AINPI work.';

const PROSE_TOKENS = [
  '[--tw-prose-body:theme(colors.ink)]',
  '[--tw-prose-headings:theme(colors.ink)]',
  '[--tw-prose-bold:theme(colors.ink)]',
  '[--tw-prose-code:theme(colors.ink)]',
  '[--tw-prose-links:theme(colors.primary.600)]',
  '[--tw-prose-quotes:theme(colors.gray.700)]',
  '[--tw-prose-quote-borders:theme(colors.gray.200)]',
  '[--tw-prose-bullets:theme(colors.gray.400)]',
].join(' ');

export const metadata: Metadata = {
  title: 'NPD connectathon: Endpoint Feedback with an AI agent',
  description: DESCRIPTION,
  openGraph: {
    title: 'NPD connectathon: test the Endpoint Feedback API with an AI agent',
    description: DESCRIPTION,
    url: 'https://ainpi.dev/connectathon',
    type: 'article',
    images: [{ url: POSTER, width: 1920, height: 1080 }],
  },
};

/** Split the README into its H1 and the rest, minus the self-link paragraph. */
function connectathonBody(body: string): { title: string; rest: string } {
  const match = body.match(/^#\s+(.+)\n/m);
  const title = match ? match[1].trim() : 'NPD connectathon';
  let rest = match ? body.replace(match[0], '') : body;
  rest = rest.replace(/\*\*Watch the one-minute walkthrough:\*\*[\s\S]*?\n\n/, '');
  return { title, rest };
}

export default function ConnectathonPage() {
  const doc = loadMarkdown(DOC_PATH, 'NPD connectathon');
  const { title, rest } = connectathonBody(doc.body);

  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <p className="eyebrow m-0">NPD connectathon · 10 December 2026</p>
        <h1 className="m-0 mt-2 font-serif text-4xl text-ink">{title}</h1>
        <p className="mt-3 text-xs text-gray-500">
          Independent AINPI work. Not produced, reviewed or endorsed by CMS, the NPD team, H1
          or HTE.
        </p>

        <figure className="mt-8">
          <video
            controls
            preload="metadata"
            poster={POSTER}
            className="w-full rounded-sm border border-gray-200"
          >
            <source src={VIDEO} type="video/mp4" />
            <a href={VIDEO}>Download the walkthrough video (MP4)</a>
          </video>
          <figcaption className="mt-2 text-sm text-gray-600">
            One-minute walkthrough: install the skill, describe what happened, and the agent
            looks up the references, writes and checks the report, and shows a dry run. The
            report in the video is sample input and was not sent.
          </figcaption>
        </figure>

        <article
          className={`measure prose mt-10 [overflow-wrap:anywhere] prose-headings:font-serif prose-headings:font-normal prose-code:font-mono prose-code:text-sm ${PROSE_TOKENS}`}
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{rest}</ReactMarkdown>
        </article>

        <footer className="mt-16 border-t pt-8 text-sm text-gray-500">
          Source:{' '}
          <a className="text-primary-600 hover:underline" href={GITHUB_URL}>
            {DOC_PATH}
          </a>
        </footer>
      </main>
    </div>
  );
}
