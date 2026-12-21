import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import Navbar from '@/components/Navbar';
// A static import, not a filesystem read: the JSON is bundled into this page at
// build time, and no path into public/api/v1 reaches the output file tracer.
import rawSpec from '../../../../public/api/v1/openapi.json';

/**
 * /developer/api: the API reference, rendered at build time from the OpenAPI
 * description at /api/v1/openapi.json. Nothing here is written by hand except
 * layout; tests/api/openapi.test.ts keeps the spec in step with the routes.
 */
export const dynamic = 'force-static';

const SPEC_URL = '/api/v1/openapi.json';
const DESCRIPTION =
  'Reference for the AINPI HTTP API and MCP servers: every public route with its parameters, authentication, cost in units, response codes and a curl example, rendered from the OpenAPI 3.1 description.';

export const metadata: Metadata = {
  title: 'API reference',
  description: DESCRIPTION,
  alternates: { canonical: 'https://ainpi.dev/developer/api' },
  openGraph: {
    title: 'API reference | AINPI',
    description: DESCRIPTION,
    url: 'https://ainpi.dev/developer/api',
    type: 'website',
  },
};

// ---- the slice of OpenAPI 3.1 this page reads ------------------------------

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  format?: string;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  description?: string;
  items?: Schema;
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
}
interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema?: Schema;
}
interface MediaType {
  schema?: Schema;
}
interface Response {
  $ref?: string;
  description?: string;
  content?: Record<string, MediaType>;
}
interface Operation {
  tags: string[];
  operationId: string;
  summary: string;
  description?: string;
  security: Record<string, string[]>[];
  parameters?: Parameter[];
  requestBody?: { content: Record<string, MediaType> };
  responses: Record<string, Response>;
  'x-ainpi-units': Record<string, number>;
  'x-ainpi-batch-limits'?: Record<string, number>;
  'x-codeSamples'?: { lang: string; label: string; source: string }[];
}
interface Spec {
  info: { title: string; version: string; summary: string; description: string };
  tags: { name: string; description: string }[];
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema>; responses: Record<string, Response> };
}

const spec = rawSpec as unknown as Spec;
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface Op {
  method: string;
  path: string;
  op: Operation;
}

function opsByTag(): { tag: Spec['tags'][number]; ops: Op[] }[] {
  const all: Op[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) if (item[method]) all.push({ method, path, op: item[method] });
  }
  return spec.tags.map((tag) => ({ tag, ops: all.filter((o) => o.op.tags.includes(tag.name)) }));
}

// ---- rendering helpers -----------------------------------------------------

/** `code`, **bold** and bare https links in a sentence. Nothing else is interpreted. */
function Inline({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|https:\/\/[^\s)`,]+[^\s)`,.])/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('`')) {
      parts.push(
        <code key={i++} className="font-mono text-[0.9em] text-ink">
          {t.slice(1, -1)}
        </code>,
      );
    } else if (t.startsWith('**')) {
      parts.push(
        <strong key={i++} className="font-semibold text-ink">
          {t.slice(2, -2)}
        </strong>,
      );
    } else {
      parts.push(
        <a key={i++} href={t} className="text-primary-600 hover:underline">
          {t.replace(/^https:\/\/ainpi\.dev/, '') || t}
        </a>,
      );
    }
    last = m.index + t.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

function Paragraphs({ text, className }: { text?: string; className?: string }) {
  if (!text) return null;
  return (
    <>
      {text.split(/\n\n+/).map((p, i) => (
        <p key={i} className={className ?? 'm-0 mt-2 text-sm text-gray-700'}>
          <Inline text={p} />
        </p>
      ))}
    </>
  );
}

function refName(ref: string): string {
  return ref.split('/').pop() ?? ref;
}

/** A one-line type for a schema: `string (date)`, `one of a, b`, `RosterResult[]`. */
function typeLabel(s?: Schema): string {
  if (!s) return '';
  if (s.$ref) return refName(s.$ref).replace(/\.schema\.json$/, ' schema');
  if (s.oneOf) return s.oneOf.map(typeLabel).join(' | ');
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return `one of ${s.enum.filter((v) => v !== null).join(', ')}`;
  const t = Array.isArray(s.type) ? s.type.join(' | ') : s.type ?? 'any';
  if (t === 'array') return `${typeLabel(s.items) || 'any'}[]`;
  const extras = [s.format, s.pattern, s.minimum !== undefined ? `${s.minimum} to ${s.maximum}` : undefined]
    .filter(Boolean)
    .join(', ');
  return extras ? `${t} (${extras})` : t;
}

function resolveSchema(s?: Schema): Schema | undefined {
  if (s?.$ref?.startsWith('#/components/schemas/')) return spec.components.schemas[refName(s.$ref)];
  return s;
}

function resolveResponse(r: Response): Response {
  if (r.$ref) return spec.components.responses[refName(r.$ref)];
  return r;
}

function authLabel(security: Operation['security']): string {
  const names = security.map((r) => Object.keys(r));
  const anonymous = names.some((n) => n.length === 0);
  const schemes = new Set(names.flat());
  if (schemes.size === 0) return 'None';
  if (anonymous) return 'Optional API key (Bearer or X-API-Key)';
  if (schemes.has('oauth2')) return 'Required: OAuth 2.1 access token, or an API key as a bearer token';
  return 'Required: API key (Bearer or X-API-Key)';
}

function unitsLabel(op: Operation): string {
  const entries = Object.entries(op['x-ainpi-units']);
  if (entries.length === 0) return 'None';
  return entries.map(([shape, n]) => `${shape} ${n}`).join(' · ');
}

const METHOD_TONE: Record<string, string> = {
  get: 'text-primary-700 border-primary-200',
  post: 'text-signal border-gray-300',
  delete: 'text-gray-600 border-gray-300',
};

function anchor(op: Operation): string {
  return op.operationId;
}

function OperationBlock({ method, path, op }: Op) {
  const params = op.parameters ?? [];
  const body = op.requestBody ? Object.entries(op.requestBody.content)[0] : undefined;
  const bodySchema = resolveSchema(body?.[1].schema);
  const sample = op['x-codeSamples']?.[0]?.source;
  return (
    <article id={anchor(op)} className="scroll-mt-20 border-t border-gray-200 pt-6">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span
          className={`border px-1.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide ${METHOD_TONE[method] ?? ''}`}
        >
          {method}
        </span>
        <code className="break-all font-mono text-sm text-ink">{path}</code>
      </div>
      <h3 className="m-0 mt-2 font-serif text-lg font-normal text-ink">{op.summary}</h3>
      <div className="measure">
        <Paragraphs text={op.description} />
      </div>

      <dl className="m-0 mt-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[8rem_1fr]">
        <dt className="eyebrow m-0 pt-0.5">Auth</dt>
        <dd className="m-0 text-gray-800">{authLabel(op.security)}</dd>
        <dt className="eyebrow m-0 pt-0.5">Units</dt>
        <dd className="m-0 font-mono text-xs text-gray-800">{unitsLabel(op)}</dd>
        {op['x-ainpi-batch-limits'] && (
          <>
            <dt className="eyebrow m-0 pt-0.5">Batch limit</dt>
            <dd className="m-0 text-gray-800">
              {Object.entries(op['x-ainpi-batch-limits'])
                .map(([tier, n]) => `${tier} ${n}`)
                .join(' · ')}{' '}
              NPIs per call
            </dd>
          </>
        )}
      </dl>

      {params.length > 0 && (
        <div className="mt-5 overflow-x-auto">
          <p className="eyebrow m-0">Parameters</p>
          <table className="mt-1 min-w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500">
                <th scope="col" className="py-1 pr-4 font-semibold">Name</th>
                <th scope="col" className="py-1 pr-4 font-semibold">In</th>
                <th scope="col" className="py-1 pr-4 font-semibold">Type</th>
                <th scope="col" className="py-1 font-semibold">Description</th>
              </tr>
            </thead>
            <tbody>
              {params.map((p) => (
                <tr key={p.name} className="border-t border-gray-200 align-top">
                  <td className="py-1.5 pr-4 font-mono text-xs text-ink">
                    {p.name}
                    {p.required && <span className="text-signal"> *</span>}
                  </td>
                  <td className="py-1.5 pr-4 text-xs text-gray-600">{p.in}</td>
                  <td className="py-1.5 pr-4 font-mono text-xs text-gray-700">{typeLabel(p.schema)}</td>
                  <td className="py-1.5 text-gray-700">
                    <Inline text={p.description ?? ''} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {body && (
        <div className="mt-5 overflow-x-auto">
          <p className="eyebrow m-0">
            Request body <span className="font-mono normal-case tracking-normal">{body[0]}</span>
            {body[1].schema?.$ref && <span className="normal-case tracking-normal">: {typeLabel(body[1].schema)}</span>}
          </p>
          {bodySchema?.properties && (
            <table className="mt-1 min-w-full border-collapse text-sm">
              <tbody>
                {Object.entries(bodySchema.properties).map(([name, s]) => (
                  <tr key={name} className="border-t border-gray-200 align-top">
                    <td className="py-1.5 pr-4 font-mono text-xs text-ink">
                      {name}
                      {bodySchema.required?.includes(name) && <span className="text-signal"> *</span>}
                    </td>
                    <td className="py-1.5 pr-4 font-mono text-xs text-gray-700">{typeLabel(s)}</td>
                    <td className="py-1.5 text-gray-700">
                      <Inline text={s.description ?? ''} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {sample && (
        <div className="mt-5">
          <p className="eyebrow m-0">Example</p>
          <pre className="m-0 mt-1 overflow-x-auto bg-gray-900 p-3 text-xs leading-relaxed text-gray-100">
            <code>{sample}</code>
          </pre>
        </div>
      )}

      <div className="mt-5 overflow-x-auto">
        <p className="eyebrow m-0">Responses</p>
        <table className="mt-1 min-w-full border-collapse text-sm">
          <tbody>
            {Object.entries(op.responses).map(([code, raw]) => {
              const r = resolveResponse(raw);
              const media = r.content ? Object.entries(r.content) : [];
              return (
                <tr key={code} className="border-t border-gray-200 align-top">
                  <td className="w-14 py-1.5 pr-4 font-mono text-xs text-ink">{code}</td>
                  <td className="py-1.5 pr-4 text-gray-700">
                    <Inline text={r.description ?? ''} />
                  </td>
                  <td className="py-1.5 font-mono text-xs text-gray-500">
                    {media.map(([type, m]) => (
                      <span key={type} className="block">
                        {type}
                        {m.schema && typeLabel(m.schema) !== 'object' ? `: ${typeLabel(m.schema)}` : ''}
                      </span>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </article>
  );
}

export default function ApiReferencePage() {
  const groups = opsByTag();
  return (
    <div className="min-h-screen bg-paper">
      <Navbar />
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6 lg:px-8">
        <p className="eyebrow m-0">
          <Link href="/developer" className="hover:underline">
            Developers
          </Link>{' '}
          / API reference
        </p>
        <h1 className="m-0 mt-2 font-serif text-4xl text-ink">{spec.info.title}</h1>
        <div className="measure mt-4">
          <p className="lede m-0">{spec.info.summary}</p>
          <Paragraphs text={spec.info.description} />
          <p className="m-0 mt-4 text-sm text-gray-700">
            Rendered from{' '}
            <a href={SPEC_URL} className="font-mono text-primary-600 hover:underline">
              {SPEC_URL}
            </a>{' '}
            (OpenAPI 3.1, version {spec.info.version}). Load that file into any OpenAPI tool to generate a
            client. Changes are dated in the{' '}
            <Link href="/changelog" className="text-primary-600 hover:underline">
              changelog
            </Link>
            .
          </p>
        </div>

        <nav aria-label="Operations" className="mt-8 border-t border-gray-300 pt-4">
          <ul className="m-0 grid list-none grid-cols-1 gap-x-8 gap-y-4 p-0 sm:grid-cols-2">
            {groups.map(({ tag, ops }) => (
              <li key={tag.name}>
                <a href={`#tag-${tag.name.replace(/\s+/g, '-').toLowerCase()}`} className="text-sm font-semibold text-ink hover:underline">
                  {tag.name}
                </a>
                <ul className="m-0 mt-1 list-none space-y-0.5 p-0">
                  {ops.map(({ method, path, op }) => (
                    <li key={op.operationId} className="text-xs">
                      <a href={`#${anchor(op)}`} className="text-gray-700 hover:underline">
                        <span className="inline-block w-12 font-mono uppercase text-gray-500">{method}</span>
                        <span className="font-mono">{path}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </nav>

        {groups.map(({ tag, ops }) => (
          <section key={tag.name} id={`tag-${tag.name.replace(/\s+/g, '-').toLowerCase()}`} className="mt-14 scroll-mt-20">
            <h2 className="rule-heading m-0 font-serif text-2xl font-normal text-ink">{tag.name}</h2>
            <p className="measure m-0 mt-2 text-sm text-gray-600">
              <Inline text={tag.description} />
            </p>
            <div className="mt-6 space-y-10">
              {ops.map((o) => (
                <OperationBlock key={o.op.operationId} {...o} />
              ))}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
