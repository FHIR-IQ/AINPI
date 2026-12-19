import Link from 'next/link';
import { AGENT_TOOLS, agentPrompt, MCP_ADDRESS } from '@/lib/profile-presentation';

/**
 * How to ask an AI agent the same questions this page answers, through the
 * public MCP server. Static text: no request, no script. Not on the print sheet.
 */
export default function AskAnAgent({ npi, kind }: { npi: string; kind: 'individual' | 'organization' }) {
  const tools = AGENT_TOOLS[kind];
  return (
    <section className="bg-white border border-gray-200 p-6 mb-6 print:hidden" aria-labelledby="agent-title">
      <h2 id="agent-title" className="eyebrow scroll-mt-20 border-b border-gray-300 pb-2 mb-4 block">
        Ask an agent
      </h2>
      <p className="text-sm text-gray-800 measure">
        An AI agent that supports MCP can read the same public sources through the AINPI server. No sign-in is needed.
      </p>
      <dl className="mt-3 text-sm text-gray-800 space-y-3">
        <div>
          <dt className="text-xs font-semibold text-gray-700">MCP address</dt>
          <dd>
            <code className="font-mono break-all">{MCP_ADDRESS}</code>
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-gray-700">Example prompt</dt>
          <dd>
            <code className="font-mono break-words">{agentPrompt(npi, kind)}</code>
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-gray-700">{tools.length === 1 ? 'Tool that answers it' : 'Tools that answer it'}</dt>
          <dd>
            {tools.map((t, i) => (
              <span key={t}>
                {i > 0 ? ', ' : ''}
                <code className="font-mono">{t}</code>
              </span>
            ))}
          </dd>
        </div>
      </dl>
      <p className="mt-3 text-sm">
        <Link href="/developer" prefetch={false} className="underline">
          Setup and the full list of tools
        </Link>
      </p>
    </section>
  );
}
