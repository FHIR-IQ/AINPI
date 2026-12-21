import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { SearchHit, SearchOutcome } from '@/lib/provider-search';

// Synthetic, check-digit-valid NPIs and invented names only. fetch is mocked; no network.
const NPI = '1234567893';
const ORG = '2000000002';

const nav = vi.hoisted(() => ({
  qs: '',
  listeners: new Set<() => void>(),
  push: vi.fn(),
  replace: vi.fn(),
  namesLoaded: vi.fn(),
}));

vi.mock('next/navigation', async () => {
  const React = await import('react');
  const router = { push: nav.push, replace: nav.replace };
  const subscribe = (l: () => void) => {
    nav.listeners.add(l);
    return () => nav.listeners.delete(l);
  };
  return {
    useRouter: () => router,
    useSearchParams: () => {
      const qs = React.useSyncExternalStore(subscribe, () => nav.qs);
      return React.useMemo(() => new URLSearchParams(qs), [qs]);
    },
  };
});
vi.mock('next/link', () => ({
  default: ({ prefetch, ...rest }: { prefetch?: boolean; href: string; children: React.ReactNode }) => (
    <a data-prefetch={String(prefetch)} {...rest} />
  ),
}));
vi.mock('@/components/Navbar', () => ({ default: () => <nav /> }));
vi.mock('@/data/taxonomy-names.json', () => {
  nav.namesLoaded();
  return { default: { '101YM0800X': 'Counselor, Mental Health', '101Y00000X': 'Counselor' } };
});

import NpdSearchPage, { metadata } from '@/app/npd/page';
import ProviderSearch from '@/components/provider-search/ProviderSearch';
import { forgetSearches } from '@/components/provider-search/run-search';

const fetchMock = vi.fn();

/** What Back, Forward or a followed link does to the page. */
function goTo(qs: string) {
  act(() => {
    nav.qs = qs;
    nav.listeners.forEach((l) => l());
  });
}

const hit = (over: Partial<SearchHit> = {}): SearchHit => ({
  npi: NPI,
  kind: 'individual',
  display_name: 'JANE DOE',
  specialty: 'Counselor',
  city: 'PITTSBURGH',
  state: 'PA',
  new_patients: null,
  badges: [],
  source: 'index',
  profile_url: `/provider/${NPI}`,
  active: true,
  credentials: ['MD'],
  approx_miles: null,
  matched_other_name: false,
  excluded_by: [],
  ...over,
});
const org = (over: Partial<SearchHit> = {}): SearchHit =>
  hit({ npi: ORG, kind: 'organization', display_name: 'EXAMPLE CLINIC LLC', specialty: null, credentials: [], ...over });

function answer(over: Partial<SearchOutcome> = {}) {
  const hits = over.hits ?? [hit(), org()];
  return {
    type: 'provider_search',
    query: { type: 'all', text: 'Jane Doe', state: 'PA', limit: 25 },
    total_results: hits.length,
    truncated: { individual: false, organization: false },
    sources: { cms_live: 'checked', index: 'checked', exclusions: READ },
    notes: [],
    ...over,
    hits,
  };
}
const READ = { leie: { status: 'checked', as_of: '2026-12-14' }, sam: { status: 'checked', as_of: '2026-12-01' } } as const;
const UNREAD = { leie: { status: 'not_checked', as_of: null }, sam: { status: 'not_checked', as_of: null } } as const;
const SAM_OLD = { ...READ, sam: { status: 'old_copy', as_of: '2026-04-30' } } as const;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const box = () => screen.getByLabelText('Name, NPI, organization, city or ZIP');
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const search = () => fireEvent.click(screen.getByRole('button', { name: 'Search' }));
const openFields = () => fireEvent.click(screen.getByRole('button', { name: /^All fields/ }));
const status = () => screen.getByRole('status');

/** Renders with a search already in the URL and waits for its answer. */
async function results(body: unknown, code = 200, headers = {}) {
  fetchMock.mockResolvedValue(json(body, code, headers));
  nav.qs = 'q=Jane+Doe&state=PA';
  render(<ProviderSearch />);
  await waitFor(() => expect(status()).not.toHaveTextContent(/^Searching/));
}

beforeEach(() => {
  nav.qs = '';
  nav.push.mockReset().mockImplementation((url: string) => {
    if (url.startsWith('/npd?')) goTo(url.slice(5));
  });
  nav.replace.mockReset();
  fetchMock.mockReset().mockImplementation(async () => json(answer()));
  vi.stubGlobal('fetch', fetchMock);
  forgetSearches();
});
afterEach(() => vi.unstubAllGlobals());

describe('the form', () => {
  it('has a labelled box, one state list and no request before a search', () => {
    render(<ProviderSearch />);
    expect(box()).toBeInTheDocument();
    const states = screen.getByLabelText('State');
    expect(within(states).getAllByRole('option')).toHaveLength(63);
    expect(within(states).getAllByRole('option')[0]).toHaveTextContent('Any state');
    expect(screen.getByRole('button', { name: /^All fields/ })).toHaveAttribute('aria-expanded', 'false');
    expect(status()).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('opens every field, still with one state list, and only then loads the specialty names', async () => {
    const { container } = render(<ProviderSearch />);
    expect(nav.namesLoaded).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Last name')).toBeNull();
    openFields();
    expect(screen.getByRole('button', { name: /^All fields/ })).toHaveAttribute('aria-expanded', 'true');
    for (const label of ['NPI', 'First name', 'Last name', 'Gender', 'Specialty', 'Credentials', 'City', 'ZIP code', 'Distance', 'Exact match only', 'Accepting new patients only', 'People and organizations', 'People', 'Organizations']) {
      expect(screen.getByLabelText(label), label).toBeInTheDocument();
    }
    expect(screen.getAllByLabelText('State')).toHaveLength(1);
    await waitFor(() => expect(container.querySelectorAll('datalist option')).toHaveLength(2));
    expect(nav.namesLoaded).toHaveBeenCalledTimes(1);
  });

  it('puts the search in the URL and sends the same search to the API', async () => {
    render(<ProviderSearch />);
    type(box(), 'Jane Doe');
    type(screen.getByLabelText('State'), 'PA');
    search();
    expect(nav.push).toHaveBeenCalledWith('/npd?q=Jane+Doe&state=PA', { scroll: false });
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/npd/search?q=Jane+Doe&state=PA');
  });

  it('sends the fields under the names the API reads', async () => {
    render(<ProviderSearch />);
    openFields();
    fireEvent.click(screen.getByLabelText('People'));
    type(screen.getByLabelText('Last name'), 'Doe');
    type(screen.getByLabelText('ZIP code'), '15213');
    type(screen.getByLabelText('Distance'), '25');
    fireEvent.click(screen.getByLabelText('Accepting new patients only'));
    search();
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/npd/search?type=individual&family=Doe&near_zip=15213&miles=25&new_patients=1',
    );
  });

  it('an empty form says what to enter and asks nothing', () => {
    render(<ProviderSearch />);
    search();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name, an NPI or a place.');
    expect(nav.push).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stays usable while a search runs, and keeps what is typed meanwhile', async () => {
    let done!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (done = r)));
    let arrive!: () => void;
    nav.push.mockImplementation((url: string) => {
      arrive = () => goTo(url.slice(5));
    });
    render(<ProviderSearch />);
    box().focus();
    type(box(), 'Jane Doe PA');
    search();
    type(box(), 'Jane Doe PA 152');
    arrive();
    expect(status()).toHaveTextContent('Searching');
    expect(box()).toHaveValue('Jane Doe PA 152');
    expect(box()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Search' })).toBeEnabled();
    await act(async () => done(json(answer())));
    expect(screen.getByRole('link', { name: 'Jane Doe' })).toBeInTheDocument();
    expect(box()).toHaveValue('Jane Doe PA 152');
    expect(box()).toHaveFocus();
  });
});

describe('a new search over an old answer', () => {
  it('takes the old answer away at once, before the URL has changed', async () => {
    await results(answer());
    nav.push.mockImplementation(() => undefined);
    type(box(), 'John Roe');
    search();
    expect(status()).toHaveTextContent('Searching');
    expect(screen.queryByRole('link', { name: 'Jane Doe' })).toBeNull();
  });
});

describe('aria-invalid on the search box', () => {
  it('is set when the problem is in the box, and goes with the next search', async () => {
    render(<ProviderSearch />);
    expect(box()).not.toHaveAttribute('aria-invalid', 'true');
    search();
    expect(box()).toHaveAttribute('aria-invalid', 'true');
    type(box(), '1234567890');
    search();
    expect(box()).toHaveAttribute('aria-invalid', 'true');
    type(box(), 'Jane Doe PA');
    search();
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(box()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('is set when the API refuses what the box holds', async () => {
    await results({ error: 'Add a state or a ZIP code.', code: 'needs_place' }, 400);
    expect(box()).toHaveAttribute('aria-invalid', 'true');
  });

  it('is not set when the problem is in another field', () => {
    render(<ProviderSearch />);
    openFields();
    type(screen.getByLabelText('NPI'), '12345');
    search();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(box()).not.toHaveAttribute('aria-invalid', 'true');
  });
});

describe('an NPI', () => {
  it('in the box opens the profile without a search', () => {
    render(<ProviderSearch />);
    type(box(), NPI);
    search();
    expect(nav.push).toHaveBeenCalledWith(`/provider/${NPI}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('in the NPI field opens the profile without a search', () => {
    render(<ProviderSearch />);
    openFields();
    type(screen.getByLabelText('NPI'), ORG);
    search();
    expect(nav.push).toHaveBeenCalledWith(`/provider/${ORG}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('with a wrong digit is refused without a request', () => {
    render(<ProviderSearch />);
    type(box(), '1234567890');
    search();
    expect(screen.getByRole('alert')).toHaveTextContent('That is not a valid NPI. Check the digits.');
    expect(nav.push).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('in a followed link is handled the same way', () => {
    nav.qs = `q=${NPI}`;
    render(<ProviderSearch />);
    expect(nav.replace).toHaveBeenCalledWith(`/provider/${NPI}`);
    goTo('npi=12345');
    expect(screen.getByRole('alert')).toHaveTextContent('That is not a valid NPI. Check the digits.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the URL', () => {
  it('a shared link restores the form, opens the fields it uses and runs the search', async () => {
    nav.qs = 'family=Doe&city=Erie&state=PA&org=Other&utm_source=x';
    render(<ProviderSearch />);
    expect(screen.getByLabelText('Last name')).toHaveValue('Doe');
    expect(screen.getByLabelText('City')).toHaveValue('Erie');
    expect(screen.getByLabelText('State')).toHaveValue('PA');
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/npd/search?family=Doe&city=Erie&state=PA']);
  });

  it('says how many fields are set when they are folded away', () => {
    nav.qs = 'family=Doe&city=Erie&state=PA';
    render(<ProviderSearch />);
    openFields();
    expect(screen.queryByLabelText('City')).toBeNull();
    expect(screen.getByRole('button', { name: 'All fields (2 in use)' })).toBeInTheDocument();
  });

  it('Back and Forward restore the form and the results, and a full answer is not asked for twice', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      json(answer({ hits: [hit({ display_name: url.includes('Roe') ? 'JOHN ROE' : 'JANE DOE' })] })),
    );
    nav.qs = 'q=Doe&state=PA';
    render(<ProviderSearch />);
    await screen.findByRole('link', { name: 'Jane Doe' });
    goTo('q=Roe&state=OH');
    await screen.findByRole('link', { name: 'John Roe' });
    expect(screen.queryByRole('link', { name: 'Jane Doe' })).toBeNull();
    goTo('q=Doe&state=PA');
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(box()).toHaveValue('Doe');
    expect(screen.getByLabelText('State')).toHaveValue('PA');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    goTo('');
    expect(box()).toHaveValue('');
    expect(status()).toBeEmptyDOMElement();
    expect(screen.queryByRole('link', { name: 'Jane Doe' })).toBeNull();
  });

  it('only the latest search may show its answer', async () => {
    const waiting: Record<string, (r: Response) => void> = {};
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((url: string, init: RequestInit) => {
      signals.push(init.signal!);
      return new Promise<Response>((r) => (waiting[url.includes('Roe') ? 'roe' : 'doe'] = r));
    });
    nav.qs = 'q=Doe&state=PA';
    render(<ProviderSearch />);
    goTo('q=Roe&state=PA');
    expect(signals[0].aborted).toBe(true);
    await act(async () => waiting.roe(json(answer({ hits: [hit({ display_name: 'JOHN ROE' })] }))));
    await act(async () => waiting.doe(json(answer({ hits: [hit({ display_name: 'JANE DOE' })] }))));
    expect(screen.getByRole('link', { name: 'John Roe' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Jane Doe' })).toBeNull();
  });

  it('Search asks again for the search already shown, even when its answer was kept', async () => {
    nav.qs = 'q=Doe&state=PA';
    render(<ProviderSearch />);
    await screen.findByRole('link', { name: 'Jane Doe' });
    search();
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a link with a word every object carries opens as an ordinary search', async () => {
    nav.qs = 'q=Doe&state=PA&gender=constructor&type=constructor';
    render(<ProviderSearch />);
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/npd/search?q=Doe&state=PA']);
  });

  it('Search runs the same search again after a failure', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'down' }, 503));
    nav.qs = 'q=Doe&state=PA';
    render(<ProviderSearch />);
    await waitFor(() => expect(status()).toHaveTextContent('The search could not run just now.'));
    search();
    await screen.findByRole('link', { name: 'Jane Doe' });
    expect(nav.push).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('results', () => {
  it('groups people and organizations, each linked to its profile without prefetch', async () => {
    await results(answer());
    const people = screen.getByRole('region', { name: /^People/ });
    const link = within(people).getByRole('link', { name: 'Jane Doe' });
    expect(link).toHaveAttribute('href', `/provider/${NPI}`);
    expect(link).toHaveAttribute('data-prefetch', 'false');
    expect(people).toHaveTextContent('MD');
    expect(people).toHaveTextContent('Counselor');
    expect(people).toHaveTextContent('Pittsburgh, PA');
    expect(people).toHaveTextContent(NPI);
    const orgs = screen.getByRole('region', { name: /^Organizations/ });
    expect(within(orgs).getByRole('link', { name: 'Example Clinic LLC' })).toHaveAttribute('href', `/provider/${ORG}`);
    expect(status()).toHaveTextContent('Showing 1 person and 1 organization.');
  });

  it('says each status in words, and nothing when there is nothing to say', async () => {
    await results(
      answer({
        hits: [
          hit({
            badges: ['excluded', 'not_in_current_cms_file'],
            active: false,
            matched_other_name: true,
            new_patients: true,
            city: null,
            state: null,
          }),
          hit({ npi: '2000000002', display_name: 'JOHN ROE', new_patients: false, active: null }),
        ],
      }),
    );
    const [first, second] = within(screen.getByRole('region', { name: /^People/ })).getAllByRole('listitem');
    for (const words of [
      'On a federal exclusion list',
      'Not in the current CMS file',
      'Inactive in the CMS file',
      'Found by another name in the CMS record',
      'Listed as accepting new patients',
      'No address in the CMS file',
    ]) {
      expect(first).toHaveTextContent(words);
      expect(second).not.toHaveTextContent(words);
    }
  });

  it.each([
    [0, 'Same ZIP code'],
    [0.4, 'About 1 mile away'],
    [7.6, 'About 8 miles away'],
  ])('%d miles reads "%s"', async (approx_miles, words) => {
    await results(answer({ hits: [hit({ approx_miles })] }));
    expect(screen.getByRole('listitem')).toHaveTextContent(words);
  });

  it('a cut-off group says so and how to narrow it, with the number shown', async () => {
    await results(
      answer({
        query: { type: 'all', text: 'Doe', state: 'PA', limit: 25 },
        truncated: { individual: true, organization: false },
      }),
    );
    expect(screen.getByRole('region', { name: /^People/ })).toHaveTextContent(
      'Showing the first 1. Add a city or first name to narrow it.',
    );
    expect(screen.getByRole('region', { name: /^Organizations/ })).not.toHaveTextContent('Showing the first');
    expect(status()).toHaveTextContent('There are more than are shown.');
  });

  it('does not advise adding what is already there', async () => {
    await results(
      answer({
        query: { type: 'individual', family: 'Doe', given: 'Jane', city: 'Erie', state: 'PA', limit: 25 },
        hits: [hit()],
        truncated: { individual: true, organization: false },
      }),
    );
    const people = screen.getByRole('region', { name: /^People/ });
    expect(people).toHaveTextContent('Add a ZIP code or specialty to narrow it.');
    expect(screen.queryByRole('region', { name: /^Organizations/ })).toBeNull();
  });

  it('a near-me tip leaves out a specialty that is already set', async () => {
    const near = { zip: '15213', miles: 5 };
    await results(
      answer({
        query: { type: 'individual', specialty: 'Counselor', near, limit: 25 },
        hits: [hit()],
        truncated: { individual: true, organization: false },
      }),
    );
    expect(screen.getByText(/^Showing the first 1/)).toHaveTextContent('Choose a shorter distance to narrow it.');
  });

  it('says "Specialty not listed" for a person only, and why a specialty can miss organizations', async () => {
    await results(
      answer({
        query: { type: 'all', text: 'Doe', specialty: 'Counselor', state: 'PA', limit: 25 },
        hits: [hit({ specialty: null })],
      }),
    );
    expect(screen.getByRole('region', { name: /^People/ })).toHaveTextContent('Specialty not listed');
    expect(screen.getByRole('region', { name: /^Organizations/ })).toHaveTextContent(
      'No organization matched. An organization with no specialty in the CMS file cannot match a search by specialty.',
    );
  });

  it('an organization without a specialty has no line about it', async () => {
    await results(answer());
    expect(screen.getByRole('region', { name: /^Organizations/ })).not.toHaveTextContent('not listed');
  });

  it('an empty group is "none matched" only when its sources were read', async () => {
    await results(answer({ hits: [hit()] }));
    expect(screen.getByRole('region', { name: /^Organizations/ })).toHaveTextContent('No organization matched.');
  });

  it('an empty group whose source was not read is not "none matched"', async () => {
    await results(
      answer({ hits: [hit()], sources: { cms_live: 'checked', index: 'not_checked', exclusions: READ }, notes: ['The search index could not be read.'] }),
    );
    const orgs = screen.getByRole('region', { name: /^Organizations/ });
    expect(orgs).toHaveTextContent('Organizations could not be checked.');
    expect(orgs).not.toHaveTextContent('matched');
    expect(screen.getByText('The search index could not be read.')).toBeInTheDocument();
  });

  it('exclusions that were not checked are said above the results and on each group', async () => {
    const note = 'The federal exclusion lists could not be read, so no exclusion was checked for these results.';
    await results(
      answer({ sources: { cms_live: 'checked', index: 'checked', exclusions: UNREAD }, notes: [note, 'Another note.'] }),
    );
    expect(screen.getAllByText(note, { exact: false })).toHaveLength(1);
    expect(screen.getByText(note, { exact: false })).toHaveTextContent('A result with no exclusion label has not been cleared.');
    for (const name of [/^People/, /^Organizations/]) {
      expect(screen.getByRole('region', { name })).toHaveTextContent('Exclusions not checked');
    }
    expect(screen.getByText('Another note.')).toBeInTheDocument();
    expect(status()).toHaveTextContent('Showing 1 person and 1 organization. Exclusions were not checked.');
  });

  it('a list that is only an old copy is named as not checked, never as cleared', async () => {
    const note = 'A result gets an exclusion label when its NPI is in OIG LEIE. Our copy of SAM is too old to count as a check.';
    await results(answer({ sources: { cms_live: 'checked', index: 'checked', exclusions: SAM_OLD }, notes: [note] }));
    expect(screen.getAllByText(note, { exact: false })).toHaveLength(1);
    for (const name of [/^People/, /^Organizations/]) {
      expect(screen.getByRole('region', { name })).toHaveTextContent('SAM not checked');
      expect(screen.getByRole('region', { name })).not.toHaveTextContent('Exclusions not checked');
    }
    expect(status()).toHaveTextContent('Showing 1 person and 1 organization. SAM exclusions were not checked.');
  });

  it('the note about exclusions links both name searches', async () => {
    await results(answer({ notes: ['A result gets an exclusion label when its NPI is in OIG LEIE.', 'Another note.'] }));
    expect(screen.getByRole('link', { name: /OIG LEIE/ })).toHaveAttribute('href', 'https://exclusions.oig.hhs.gov/');
    expect(screen.getByRole('link', { name: /SAM/ })).toHaveAttribute('href', 'https://sam.gov/search/?index=ex');
    expect(screen.getAllByText(/A result gets an exclusion label when its NPI is in/)).toHaveLength(1);
  });

  it('the status line says nothing about exclusions when they were checked', async () => {
    await results(answer());
    expect(status()).not.toHaveTextContent('Exclusions');
  });

  it('still says so when the answer carries no note about it', async () => {
    await results(answer({ sources: { cms_live: 'checked', index: 'checked', exclusions: UNREAD } }));
    expect(screen.getByText(/A result with no exclusion label has not been cleared/)).toHaveTextContent('exclusion lists could not be read');
  });
});

describe('no answer, four ways', () => {
  const none = { hits: [] as SearchHit[] };
  const CASES: [string, [unknown, number?, Record<string, string>?], string][] = [
    ['nothing matched', [answer(none)], 'No match for this search in the CMS data we searched'],
    ['could not run', [{ error: 'INTERNAL DETAIL' }, 503], 'The search could not run just now. Nothing was checked. Try again in a minute.'],
    ['too many searches', [{ error: 'Rate limit exceeded (per minute).' }, 429, { 'retry-after': '60' }], 'Too many searches from this address. Try again in 60 seconds.'],
    ['refused', [{ error: 'Add a state or a ZIP code.', code: 'needs_place' }, 400], 'Add a state or a ZIP code.'],
  ];

  it.each(CASES)('%s never reads like the others', async (_name, [body, code, headers], words) => {
    const { container } = { container: document.body };
    await results(body, code, headers);
    expect(container).toHaveTextContent(words);
    for (const [, , other] of CASES) if (other !== words) expect(container).not.toHaveTextContent(other);
    expect(container).not.toHaveTextContent('INTERNAL DETAIL');
  });

  it('the API sentence for a refusal is an alert inside the form, not a result', async () => {
    await results({ error: 'Add a state or a ZIP code.', code: 'needs_place' }, 400);
    expect(screen.getByRole('search')).toContainElement(screen.getByRole('alert'));
    expect(status()).toBeEmptyDOMElement();
  });

  it('nothing matched comes with things to try and the NPPES search', async () => {
    await results(answer({ ...none, notes: ['A note.'] }));
    const tries = screen.getByRole('list', { name: 'Things to try' });
    expect(within(tries).getAllByRole('listitem').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('link', { name: /NPPES/ })).toHaveAttribute('href', 'https://npiregistry.cms.hhs.gov/search');
    expect(screen.getByText('A note.')).toBeInTheDocument();
  });

  it.each([
    { cms_live: 'not_checked', index: 'checked', exclusions: READ } as const,
    { cms_live: 'checked', index: 'not_checked', exclusions: READ } as const,
  ])('an empty answer with an unread source is not "no match": %j', async (sources) => {
    await results(answer({ ...none, sources, notes: ['A source was not read.'] }));
    expect(document.body).not.toHaveTextContent('No match in the CMS directory');
    expect(status()).toHaveTextContent('Part of this search could not run, and the rest found nothing.');
    expect(screen.getByText('A source was not read.')).toBeInTheDocument();
  });

  it.each([
    ['3600', 'Try again in about 1 hour.'],
    ['600', 'Try again in about 10 minutes.'],
    [null, 'Try again later.'],
  ])('a 429 with Retry-After %s says "%s"', async (after, words) => {
    await results({ error: 'x' }, 429, after ? { 'retry-after': after } : {});
    expect(status()).toHaveTextContent(words);
  });

  it('a 503 that lasts longer does not promise a minute', async () => {
    await results({ error: 'x' }, 503, { 'retry-after': '3600' });
    expect(status()).toHaveTextContent('Nothing was checked. Try again in about 1 hour.');
  });

  it.each([
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a server error', async () => json({ error: 'Search failed: INTERNAL DETAIL' }, 500)],
    ['a body that is not JSON', async () => new Response('<html>')],
    ['another answer shape', async () => json({ type: 'search', data: {}, total_results: 0 })],
  ])('%s is "could not run"', async (_name, reply) => {
    fetchMock.mockImplementation(reply);
    nav.qs = 'q=Doe&state=PA';
    render(<ProviderSearch />);
    await waitFor(() => expect(status()).toHaveTextContent('The search could not run just now. Nothing was checked.'));
    expect(document.body).not.toHaveTextContent('INTERNAL DETAIL');
  });
});

describe('the page', () => {
  it('names itself, links the rest of the site and uses plain words', async () => {
    const { container } = render(<NpdSearchPage />);
    openFields();
    await waitFor(() => expect(container.querySelectorAll('datalist option')).toHaveLength(2));
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'What this searches' })).toBeInTheDocument();
    for (const href of ['/findings', '/npi']) expect(container.querySelector(`a[href="${href}"]`)).not.toBeNull();
    expect(container.textContent).not.toMatch(/\u2014|FHIR|PractitionerRole|endpoint/i);
    expect(metadata.alternates?.canonical).toBe('/npd');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
