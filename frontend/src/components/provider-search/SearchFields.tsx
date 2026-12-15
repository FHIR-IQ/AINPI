import { useEffect, useState } from 'react';
import { DISTANCES, type SearchForm } from '@/lib/provider-search-params';
import { INPUT, type SetFields } from './SearchBox';

type TextField = 'npi' | 'family' | 'given' | 'specialty' | 'credential' | 'city' | 'zip';

const KINDS: [SearchForm['type'], string][] = [
  ['all', 'People and organizations'],
  ['individual', 'People'],
  ['organization', 'Organizations'],
];

/** Every other field. Mounted only while it is open, which is when the specialty names are loaded. */
export default function SearchFields({ form, set, clear }: { form: SearchForm; set: SetFields; clear: () => void }) {
  const [specialties, setSpecialties] = useState<string[]>([]);
  useEffect(() => {
    let open = true;
    // Without the names the field still takes typed words, so a failed load changes nothing else.
    import('@/data/taxonomy-names.json').then(
      (m) => {
        if (open) setSpecialties([...new Set(Object.values(m.default as Record<string, string>))].sort());
      },
      () => undefined,
    );
    return () => {
      open = false;
    };
  }, []);

  const text = (name: TextField, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="min-w-0">
      <label htmlFor={`search-${name}`} className="label">
        {label}
      </label>
      <input
        id={`search-${name}`}
        type="text"
        value={form[name]}
        onChange={(e) => set({ [name]: e.target.value })}
        autoComplete="off"
        className={INPUT}
        {...extra}
      />
    </div>
  );
  const check = (name: 'exact' | 'newPatients', label: string) => (
    <label className="flex items-center gap-2 text-sm text-gray-800 min-h-[32px]">
      <input
        type="checkbox"
        checked={form[name]}
        onChange={(e) => set({ [name]: e.target.checked })}
        className="h-4 w-4 accent-primary-600"
      />
      {label}
    </label>
  );

  return (
    <div className="border-t border-gray-200 mt-3 pt-4">
      <fieldset className="mb-4">
        <legend className="label">Look for</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          {KINDS.map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-sm text-gray-800 min-h-[32px]">
              <input
                type="radio"
                name="search-type"
                value={value}
                checked={form.type === value}
                onChange={() => set({ type: value })}
                className="h-4 w-4 accent-primary-600"
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {text('family', 'Last name')}
        {text('given', 'First name')}
        <div className="min-w-0">
          <label htmlFor="search-gender" className="label">
            Gender
          </label>
          <select
            id="search-gender"
            value={form.gender}
            onChange={(e) => set({ gender: e.target.value as SearchForm['gender'] })}
            className={INPUT}
          >
            <option value="">Any</option>
            <option value="female">Female</option>
            <option value="male">Male</option>
          </select>
        </div>
        {text('specialty', 'Specialty', { list: 'search-specialties' })}
        <datalist id="search-specialties">
          {specialties.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        {text('credential', 'Credentials')}
        {text('npi', 'NPI', { inputMode: 'numeric' })}
        {text('city', 'City')}
        {text('zip', 'ZIP code', { inputMode: 'numeric' })}
        <div className="min-w-0">
          <label htmlFor="search-miles" className="label">
            Distance
          </label>
          <select
            id="search-miles"
            value={form.miles}
            onChange={(e) => set({ miles: e.target.value })}
            className={INPUT}
          >
            <option value="">This ZIP code only</option>
            {DISTANCES.map((miles) => (
              <option key={miles} value={miles}>
                Within {miles} miles
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1 mt-4">
        {check('exact', 'Exact match only')}
        {check('newPatients', 'Accepting new patients only')}
      </div>
      <p className="text-sm text-gray-600 mt-2">The state chosen above applies to these fields too.</p>
      <div className="flex flex-wrap items-center gap-4 mt-4">
        <button type="submit" className="btn-primary min-h-[44px]">
          Search with these fields
        </button>
        <button type="button" onClick={clear} className="text-sm underline text-gray-700 min-h-[44px]">
          Clear all fields
        </button>
      </div>
    </div>
  );
}
