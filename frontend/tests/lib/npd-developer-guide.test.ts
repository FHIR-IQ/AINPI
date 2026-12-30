import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { headingId } from '@/lib/heading-id';

const doc = fs.readFileSync(path.join(process.cwd(), '../docs/npd-developer-guide.md'), 'utf8');
const prose = doc.replace(/```[\s\S]*?```/g, '');
const server = fs.readFileSync(path.join(process.cwd(), 'src/lib/mcp-server.ts'), 'utf8');

describe('CMS provider directory guide', () => {
  it('links only to sections that exist', () => {
    const ids = [...prose.matchAll(/^#{2,3} (.+)$/gm)].map((m) => headingId(m[1]));
    const anchors = [...prose.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
    expect(anchors.length).toBeGreaterThan(4);
    for (const a of anchors) expect(ids).toContain(a);
  });

  it('names only MCP tools that the server registers', () => {
    const section = prose.slice(prose.indexOf('### Connect the tools'), prose.indexOf('### Add the skills'));
    const tools = [...section.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]);
    expect(new Set(tools).size).toBe(17);
    for (const t of tools) expect(server).toContain(`'${t}'`);
  });

  it('names only skills in the repository', () => {
    const dir = path.join(process.cwd(), '../databricks/skills');
    const section = prose.slice(prose.indexOf('### Add the skills'), prose.indexOf('### Test the agent'));
    const skills = [...section.matchAll(/^\| `([a-z-]+)`/gm)].map((m) => m[1]);
    expect(skills.sort()).toEqual(fs.readdirSync(dir).filter((f) => fs.existsSync(path.join(dir, f, 'SKILL.md'))).sort());
  });

  it('matches the published December readings it quotes', () => {
    const { rows } = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public/api/v1/dq-results.json'), 'utf8'));
    const get = (id: string) => rows.find((r: Record<string, unknown>) =>
      r.rule_id === id && r.release_date === '2026-12-10' && !r.superseded_by);
    const n = (v: number) => v.toLocaleString('en-US');
    expect(doc).toContain(n(get('npi-check-digit').denominator));
    expect(doc).toContain(n(get('role-references-resolve').denominator));
    expect(doc).toContain(n(get('ssn-exposures').denominator));
    expect(doc).toContain(`${(get('endpoint-org-linkage').value * 100).toFixed(1)}%`);
    expect(doc).toContain(`${(get('role-specialty-agreement').value * 100).toFixed(1)}%`);
    expect(doc).toContain(`${(get('practitioner-phone-reachability').value * 100).toFixed(1)}%`);
  });
});
