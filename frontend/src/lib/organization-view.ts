/**
 * The two lists an organization's page shows: the people with a role there and
 * the locations it manages. Pure. A list that could not be read and an empty
 * list are different states with different words.
 */
import type { CmsList, CmsRecord } from '@/lib/cms-fhir';
import { managedPlaces, taxonomyText, type PlaceFact } from '@/lib/provider-view';
import { readableName } from '@/lib/readable-name';

const SHOWN_MAX = 50;

export interface StaffFact {
  npi: string | null;
  name: string | null;
  specialties: string[];
  inactive: boolean;
}

export interface ShownList<T> {
  /** One sentence: how many there are and how many are shown, or why there is no list. */
  summary: string;
  items: T[];
  /** The page shows part of a list it read: CMS lists more, or more were read than are shown. */
  cut?: boolean;
}

const NOT_READ = 'This list could not be read just now, so it is not shown.';
const NO_RECORD = 'The CMS directory has no current record of this organization, so there is no list to show.';

const count = (n: number) => n.toLocaleString('en-US');

/** "the first 50 people are shown", "the first person is shown" */
const firstShown = (n: number, one: string, many: string) =>
  n === 1 ? `the first${one} is shown` : `the first ${count(n)}${many} are shown`;

function show<In, Out>(
  list: CmsList<In>,
  toItems: (items: In[]) => Out[],
  words: { none: string; total: (n: number) => string; entries: string; one: string; many: string },
): ShownList<Out> {
  if (!list.checked) return { summary: NOT_READ, items: [] };
  const items = toItems(list.items).slice(0, SHOWN_MAX);
  const shown = firstShown(items.length, words.one, words.many);
  if (!list.complete) {
    const listed = list.total === null ? `CMS lists more ${words.entries} here than could be read in full` : `CMS lists ${count(list.total)} ${words.entries} here`;
    return { summary: `${listed}; ${shown}.`, items, cut: true };
  }
  if (items.length === 0) return { summary: words.none, items };
  const rest = list.items.length > items.length ? ` The first ${SHOWN_MAX} are shown.` : '';
  return { summary: `${words.total(list.items.length)}.${rest}`, items, cut: list.items.length > items.length };
}

export function buildOrganizationLists(cms: CmsRecord): { staff: ShownList<StaffFact>; locations: ShownList<PlaceFact> } {
  if (!(cms.checked && cms.found && cms.kind === 'organization')) {
    const empty = { summary: cms.checked ? NO_RECORD : NOT_READ, items: [] };
    return { staff: empty, locations: empty };
  }
  return {
    staff: show(
      cms.staff,
      (people) =>
        people.map((p) => ({
          npi: p.npi,
          name: p.name && readableName(p.name, 'individual'),
          specialties: p.specialties.map((s) => taxonomyText(s.code, s.display)),
          inactive: p.active === false,
        })),
      {
        none: 'The CMS file names nobody at this organization.',
        total: (n) => `${count(n)} ${n === 1 ? 'person' : 'people'}`,
        entries: 'roles',
        one: ' person',
        many: ' people',
      },
    ),
    locations: show(cms.locations, managedPlaces, {
      none: 'The CMS file lists no location that this organization manages.',
      total: (n) => `${count(n)} ${n === 1 ? 'location' : 'locations'}`,
      entries: 'locations',
      one: '',
      many: '',
    }),
  };
}
