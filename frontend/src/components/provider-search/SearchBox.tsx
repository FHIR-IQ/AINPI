import { SEARCH_STATES, type SearchForm } from '@/lib/provider-search-params';

export const INPUT =
  'input-field min-h-[44px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-600';

export type SetFields = (fields: Partial<SearchForm>) => void;

/** The text box, the one state list and the Search button. */
export default function SearchBox({
  form,
  set,
  errorId,
  invalid,
}: {
  form: SearchForm;
  set: SetFields;
  /** The id of the message about this form, when there is one. */
  errorId?: string;
  /** That message is about what the text box holds. */
  invalid: boolean;
}) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-[1fr_14rem_auto] sm:items-end">
        <div className="min-w-0">
          <label htmlFor="search-q" className="label">
            Name, NPI, organization, city or ZIP
          </label>
          <input
            id="search-q"
            type="text"
            value={form.q}
            onChange={(e) => set({ q: e.target.value })}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            aria-invalid={invalid || undefined}
            aria-describedby={errorId ? `${errorId} search-q-hint` : 'search-q-hint'}
            className={INPUT}
          />
        </div>
        <div className="min-w-0">
          <label htmlFor="search-state" className="label">
            State
          </label>
          <select
            id="search-state"
            value={form.state}
            onChange={(e) => set({ state: e.target.value })}
            className={INPUT}
          >
            <option value="">Any state</option>
            {SEARCH_STATES.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn-primary min-h-[44px] px-6">
          Search
        </button>
      </div>
      <p id="search-q-hint" className="text-sm text-gray-600 mt-2">
        A name needs a state or a ZIP code with it, for example &ldquo;Jane Doe PA&rdquo; or &ldquo;Doe, Jane&rdquo;
        with a state chosen. An NPI needs nothing else.
      </p>
    </>
  );
}
