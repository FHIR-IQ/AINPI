import { describe, expect, it } from 'vitest';
import { render, within } from '@testing-library/react';
import ProfileBreadcrumb from '@/components/provider/ProfileBreadcrumb';
import ProfileSummary from '@/components/provider/ProfileSummary';
import FixCard from '@/components/provider/FixCard';
import CommonQuestions from '@/components/provider/CommonQuestions';
import { FACT_LABEL } from '@/lib/record-check-labels';
import { profileSummary } from '@/lib/profile-summary';
import { commonQuestions } from '@/lib/profile-questions';
import { buildProfileView, type ProfileView } from '@/lib/provider-view';
import type { ProviderProfile } from '@/lib/provider-profile';
import type { Fact, RecordCheck, Verdict } from '@/lib/record-check';
import { buildProfile, cmsPerson, cmsOrg, nppes, nppesOrg } from '../profile-fixtures';

const tax = { code: '207Q00000X', desc: 'Family Medicine', state: 'PA' };
const here = { line: '1 Test St', city: 'Testville', state: 'PA', postal_code: '19000', phone: null, fax: null };

async function individual(): Promise<{ p: ProviderProfile; v: ProfileView }> {
  const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes({ credential: 'MD', primary_taxonomy: tax, practice_location: here }) });
  return { p, v: buildProfileView(p) };
}
const withVerdicts = (c: RecordCheck, verdicts: [Fact, Verdict][]): RecordCheck => ({
  ...c,
  rows: c.rows.map((r) => {
    const hit = verdicts.find(([f]) => f === r.fact);
    return hit ? { ...r, verdict: hit[1] } : { ...r, verdict: 'ok' as const };
  }),
});

describe('ProfileBreadcrumb', () => {
  it('shows search, state, specialty and the current name', async () => {
    const { v } = await individual();
    const { container } = render(<ProfileBreadcrumb view={v} kind="individual" />);
    const nav = container.querySelector('nav[aria-label="Breadcrumb"]')!;
    expect(nav.querySelector('ol')).toBeTruthy();
    const links = [...nav.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);
    expect(links).toEqual([
      ['Provider search', '/npd'],
      [v.header.specialty, '/npd?state=PA&specialty=207Q00000X'],
    ]);
    // A whole-state search is refused by /npd, so the state is text.
    const crumbs = [...nav.querySelectorAll('li')].map((li) => li.textContent);
    expect(crumbs).toContain('PA/');
    expect(nav.className).toContain('print:hidden');
    const cur = nav.querySelector('[aria-current="page"]')!;
    expect(cur.textContent).toBe(v.header.name);
    expect(cur.closest('a')).toBeNull();
  });

  it('has no state or specialty crumb without a state', async () => {
    const p = await buildProfile(cmsPerson(), { fetchNppes: async () => nppes() });
    const v = buildProfileView(p);
    expect(v.header.state).toBeNull();
    const { container } = render(<ProfileBreadcrumb view={v} kind="individual" />);
    expect([...container.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Provider search']);
    expect(container.querySelectorAll('li').length).toBe(2);
  });

  it('an organization has no specialty crumb', async () => {
    const p = await buildProfile(cmsOrg(), { fetchNppes: async () => nppesOrg({ practice_location: here }) });
    const v = buildProfileView(p);
    expect(v.header.state).toBe('PA');
    const { container } = render(<ProfileBreadcrumb view={v} kind="organization" />);
    expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/npd']);
    expect(container.textContent).toContain('PA');
  });
});

describe('FixCard', () => {
  it('names a Problem and a Review row and links the fix list', async () => {
    const { p } = await individual();
    const check = withVerdicts(p.record_check, [['license', 'problem'], ['specialty', 'review']]);
    const { container } = render(<FixCard check={check} />);
    const text = container.textContent!;
    expect(text).toContain('Is this your record? 2 things to check');
    expect(text).toContain(FACT_LABEL.license);
    expect(text).toContain(FACT_LABEL.specialty);
    expect(container.querySelector('a')!.getAttribute('href')).toBe('#fix-list-title');
    expect(container.querySelector('section, div')!.className).toContain('border-signal');
  });

  it('uses the amber tone for Review only, and singular wording', async () => {
    const { p } = await individual();
    const { container } = render(<FixCard check={withVerdicts(p.record_check, [['name', 'review']])} />);
    expect(container.textContent).toContain('Is this your record? 1 thing to check');
    expect(container.innerHTML).toContain('border-amber-700');
    expect(container.innerHTML).not.toContain('border-signal');
  });

  it('renders nothing without a Problem or Review row', async () => {
    const { p } = await individual();
    const rows = p.record_check.rows.map((r, i) => ({
      ...r,
      verdict: (['ok', 'not_stated', 'none_found', 'not_checked'] as Verdict[])[i % 4],
    }));
    const { container } = render(<FixCard check={{ ...p.record_check, rows }} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('ProfileSummary', () => {
  it('renders exactly the summary sentences under a Summary eyebrow', async () => {
    const { p, v } = await individual();
    const { container } = render(<ProfileSummary profile={p} view={v} />);
    expect(container.querySelector('.eyebrow')!.textContent).toBe('Summary');
    expect(container.querySelector('p')!.textContent).toBe(profileSummary(p, v).join(' '));
  });
});

describe('CommonQuestions', () => {
  it('renders one dt and one dd per question', async () => {
    const { p, v } = await individual();
    const { container } = render(<CommonQuestions profile={p} view={v} />);
    const qs = commonQuestions(p, v);
    expect(container.querySelector('h2#questions-title')!.textContent).toBe('Common questions');
    expect(container.querySelectorAll('dl dt').length).toBe(qs.length);
    expect(container.querySelectorAll('dl dd').length).toBe(qs.length);
    expect(within(container as HTMLElement).getByText(qs[0].q)).toBeTruthy();
  });
});
