/**
 * The OpenAPI description at /api/v1/openapi.json is hand-maintained, so
 * these tests are what keeps it honest:
 *
 *   (a) it is structurally OpenAPI 3.1 and every local $ref resolves;
 *   (b) every route handler under src/app/api and src/app/.well-known is
 *       either documented or listed in EXCLUDED with a reason, so a new
 *       route cannot ship undocumented;
 *   (c) the MCP tool list in the spec equals the tools registered in
 *       src/lib/mcp-server.ts;
 *   (e) every x-ainpi-units entry matches ROUTE_COST, so a repricing
 *       cannot leave the reference behind.
 *
 * (d), validating static fixtures against their JSON Schemas, is left to
 * analysis/validate_contract.py in CI: no draft 2020-12 validator is a
 * direct dependency of the frontend, and none is added for this.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { ROUTE_COST } from '@/lib/rate-limit';

const FRONTEND = path.resolve(__dirname, '..', '..');
const SPEC_PATH = path.join(FRONTEND, 'public', 'api', 'v1', 'openapi.json');
const SCHEMAS_DIR = path.join(FRONTEND, 'public', 'api', 'v1', 'schemas');
const spec = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'));

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/**
 * Routes deliberately left out of the public reference. Each needs a reason;
 * adding a route here is a decision, not a way to make the test pass.
 */
const EXCLUDED: Record<string, string> = {
  '/api/v1/admin/marketplace-installs-poll': 'Cron job, Bearer CRON_SECRET only.',
  '/api/v1/admin/suppression-confirm': 'Cron job, Bearer CRON_SECRET only.',
  '/api/v1/admin/trial-reminders': 'Cron job, Bearer CRON_SECRET only.',
  '/api/v1/admin/watch-check': 'Cron job, Bearer CRON_SECRET only.',
  '/api/v1/admin/weekly-report': 'Cron job, Bearer CRON_SECRET only.',
  '/api/v1/marketplace-install': 'Inbound Resend webhook, signed.',
  '/api/v1/privacy/remove-inbound': 'Inbound Resend webhook, signed.',
  '/api/v1/subscribe': 'Form backend for /subscribe.',
  '/api/v1/download-report': 'Form backend for /download.',
  '/api/v1/npd-mcp/participate': 'Form backend for /npd-mcp.',
  '/api/v1/privacy/remove': 'Form backend for /privacy/remove.',
  '/api/v1/healthcare-service-survey': 'Form backend for /payer-healthcare-service-survey.',
  '/api/v1/partners/apply': 'Form backend for /access#partner.',
  '/api/v1/trial': 'Form backend for /access.',
  '/api/v1/watch/subscribe': 'Form backend for /watch, which is switched off.',
  '/api/v1/watch/confirm': 'Link target in a /watch email.',
  '/api/v1/watch/unsubscribe': 'Link target in a /watch email.',
  '/api/npd/geo-search': 'Backs the /npd page; may change with it.',
  '/api/npd/org': 'Backs site pages; may change with them.',
  '/api/npd/state-detail': 'Backs /data-quality; may change with it.',
  '/api/npd/relationships': 'Backs /data-quality; may change with it.',
  '/api/npd/org-analysis': 'Backs /insights; may change with it.',
  '/api/v1/subscribers/count': 'Backs the site footer; may change with it.',
};

/** src/app/<dir>/.../route.ts -> URL path; [x] -> {x}; [[...x]] -> the base path. */
function routeFiles(): { file: string; url: string }[] {
  const out: { file: string; url: string }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'route.ts') {
        const rel = path.relative(path.join(FRONTEND, 'src', 'app'), path.dirname(p)).split(path.sep);
        const segs = rel
          .filter((s) => !/^\[\[\.\.\..+\]\]$/.test(s))
          .map((s) => s.replace(/^\[(.+)\]$/, '{$1}'));
        out.push({ file: p, url: '/' + segs.join('/') });
      }
    }
  };
  walk(path.join(FRONTEND, 'src', 'app', 'api'));
  walk(path.join(FRONTEND, 'src', 'app', '.well-known'));
  return out;
}

function exportedMethods(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8');
  const found = new Set<string>();
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) {
    found.add(m[1].toLowerCase());
  }
  for (const m of src.matchAll(/export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) found.add(m[1].toLowerCase());
  return [...found];
}

function operations(): { path: string; method: string; op: Record<string, unknown> }[] {
  const out: { path: string; method: string; op: Record<string, unknown> }[] = [];
  for (const [p, item] of Object.entries(spec.paths as Record<string, Record<string, unknown>>)) {
    for (const m of METHODS) if (item[m]) out.push({ path: p, method: m, op: item[m] as Record<string, unknown> });
  }
  return out;
}

function resolvePointer(pointer: string): unknown {
  return pointer
    .replace(/^#\//, '')
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), spec);
}

function allRefs(node: unknown, acc: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((n) => allRefs(n, acc));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') acc.push(v);
      else allRefs(v, acc);
    }
  }
  return acc;
}

describe('openapi.json structure', () => {
  it('is OpenAPI 3.1 with info and a server', () => {
    expect(spec.openapi).toMatch(/^3\.1\.\d+$/);
    expect(typeof spec.info.title).toBe('string');
    expect(typeof spec.info.version).toBe('string');
    expect(spec.servers).toEqual([{ url: 'https://ainpi.dev' }]);
  });

  it('gives every operation a summary, an operationId, responses, a known tag and units', () => {
    const tags = new Set((spec.tags as { name: string }[]).map((t) => t.name));
    const ids = new Set<string>();
    for (const { path: p, method, op } of operations()) {
      const where = `${method.toUpperCase()} ${p}`;
      expect(op.summary, where).toBeTruthy();
      expect(op.operationId, where).toBeTruthy();
      expect(ids.has(op.operationId as string), `duplicate operationId at ${where}`).toBe(false);
      ids.add(op.operationId as string);
      expect(Object.keys((op.responses as object) ?? {}).length, where).toBeGreaterThan(0);
      for (const t of op.tags as string[]) expect(tags.has(t), `${where} tag ${t}`).toBe(true);
      expect(op['x-ainpi-units'], `${where} x-ainpi-units`).toBeTypeOf('object');
      expect(Array.isArray(op.security), `${where} security`).toBe(true);
    }
  });

  it('resolves every local $ref, and every remote one to a published schema file', () => {
    for (const r of allRefs(spec)) {
      if (r.startsWith('#/')) {
        expect(resolvePointer(r), r).toBeDefined();
      } else {
        const m = r.match(/^https:\/\/ainpi\.dev\/api\/v1\/schemas\/([a-z_]+\.schema\.json)$/);
        expect(m, `unexpected remote $ref ${r}`).not.toBeNull();
        expect(fs.existsSync(path.join(SCHEMAS_DIR, m![1])), r).toBe(true);
      }
    }
  });

  it('declares every path parameter it uses', () => {
    for (const { path: p, method, op } of operations()) {
      const inPath = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      const declared = ((op.parameters as { name: string; in: string }[]) ?? [])
        .filter((x) => x.in === 'path')
        .map((x) => x.name);
      expect(declared.sort(), `${method} ${p}`).toEqual(inPath.sort());
    }
  });

  it('names only security schemes that exist', () => {
    const schemes = new Set(Object.keys(spec.components.securitySchemes));
    for (const { op } of operations()) {
      for (const req of op.security as Record<string, string[]>[]) {
        for (const k of Object.keys(req)) expect(schemes.has(k), k).toBe(true);
      }
    }
  });
});

describe('route coverage', () => {
  const routes = routeFiles();

  it('finds the route handlers (positive control)', () => {
    expect(routes.length).toBeGreaterThan(25);
    expect(routes.map((r) => r.url)).toContain('/api/npd/search');
    expect(routes.map((r) => r.url)).toContain('/api/v1/interaction-reports/{reportId}');
    expect(routes.map((r) => r.url)).toContain('/.well-known/oauth-protected-resource');
  });

  it('documents or excludes every route, with a reason', () => {
    const undocumented = routes
      .map((r) => r.url)
      .filter((u) => !spec.paths[u] && !EXCLUDED[u]);
    expect(undocumented, 'add these to openapi.json, or to EXCLUDED with a reason').toEqual([]);
    for (const reason of Object.values(EXCLUDED)) expect(reason.length).toBeGreaterThan(10);
  });

  it('documents every exported method of a documented route', () => {
    for (const r of routes) {
      if (!spec.paths[r.url]) continue;
      for (const m of exportedMethods(r.file)) {
        expect(spec.paths[r.url][m], `${m.toUpperCase()} ${r.url}`).toBeDefined();
      }
    }
  });

  it('lists no route as both documented and excluded, and no excluded route that is gone', () => {
    const urls = new Set(routes.map((r) => r.url));
    for (const u of Object.keys(EXCLUDED)) {
      expect(spec.paths[u], `${u} is excluded and documented`).toBeUndefined();
      expect(urls.has(u), `${u} is excluded but no route.ts exists`).toBe(true);
    }
  });

  it('documents no live route that does not exist', () => {
    const urls = new Set(routes.map((r) => r.url));
    for (const p of Object.keys(spec.paths)) {
      if (p.startsWith('/api/v1/') && p.match(/\.(json|ttl)$/)) continue; // static files under public/
      if (p.startsWith('/.well-known/oauth-protected-resource')) continue; // one catch-all route
      expect(urls.has(p), p).toBe(true);
    }
  });

  it('points every static path at a file that exists', () => {
    const pub = path.join(FRONTEND, 'public');
    const samples: Record<string, string> = { '{slug}': 'endpoint-org-linkage', '{state}': 'pa' };
    for (const p of Object.keys(spec.paths)) {
      if (!(p.startsWith('/api/v1/') && p.match(/\.(json|ttl)$/))) continue;
      const file = p.replace(/\{[a-z]+\}/g, (k) => samples[k]);
      expect(fs.existsSync(path.join(pub, file)), file).toBe(true);
    }
  });
});

describe('MCP tools', () => {
  const src = fs.readFileSync(path.join(FRONTEND, 'src', 'lib', 'mcp-server.ts'), 'utf8');
  const registered = [...src.matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]);

  it('reads the registered tools (positive control)', () => {
    expect(registered).toContain('lookup_npi');
    expect(registered.length).toBe(17);
  });

  // /api/account/mcp leaves out the two sandbox tools (buildMcpHandler({ sandboxTools: false })).
  const sandbox = ['report_interaction', 'get_interaction_report'];
  const served: Record<string, string[]> = {
    '/api/mcp': registered,
    '/api/account/mcp': registered.filter((t) => !sandbox.includes(t)),
  };

  it('leaves exactly the two sandbox tools off /api/account/mcp (positive control)', () => {
    for (const t of sandbox) expect(registered).toContain(t);
    expect(served['/api/account/mcp'].length).toBe(15);
  });

  for (const p of ['/api/mcp', '/api/account/mcp']) {
    it(`lists exactly the tools served on POST ${p}`, () => {
      const op = spec.paths[p].post;
      expect([...op['x-ainpi-mcp-tools']].sort()).toEqual([...served[p]].sort());
      const named = [...(op.description as string).matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
      for (const t of served[p]) expect(named, t).toContain(t);
      for (const n of named.filter((x) => x.includes('_') && !x.includes(':'))) {
        expect(served[p], `description names ${n}, which is not a tool served there`).toContain(n);
      }
    });
  }
});

describe('developer page tool table', () => {
  it('lists exactly the registered MCP tools', () => {
    const page = fs.readFileSync(path.join(FRONTEND, 'src', 'app', 'developer', 'page.tsx'), 'utf8');
    const table = page.slice(page.indexOf('const MCP_TOOL_GROUPS'), page.indexOf('function EndpointCard'));
    const listed = [...table.matchAll(/name: '([a-z_]+)'/g)].map((m) => m[1]);
    const src = fs.readFileSync(path.join(FRONTEND, 'src', 'lib', 'mcp-server.ts'), 'utf8');
    const registered = [...src.matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual(registered.sort());
  });
});

describe('units', () => {
  it('match ROUTE_COST for every shape the spec names', () => {
    const extra = new Set(['per_npi']);
    for (const { path: p, method, op } of operations()) {
      for (const [shape, units] of Object.entries(op['x-ainpi-units'] as Record<string, number>)) {
        if (extra.has(shape)) continue;
        expect(ROUTE_COST[shape], `${method} ${p} names unknown shape ${shape}`).toBeDefined();
        expect(units, `${method} ${p} ${shape}`).toBe(ROUTE_COST[shape]);
      }
    }
  });
});
