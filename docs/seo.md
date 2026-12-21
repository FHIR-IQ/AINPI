# Search engine notes for the provider search

Written 2026-12-20. Covers `/npd`, the NPI lookup and provider search.

## Target queries

People looking for a provider type phrases such as "NPI lookup", "NPI search", "NPPES lookup" and "NPPES search". Others type "provider data search", "doctor search", "find a doctor by NPI" or "national provider directory search". The page should rank for these on its content. It must also say plainly that AINPI is independent and that the official registry is the NPPES NPI Registry at <https://npiregistry.cms.hhs.gov/>.

## What was already right

Checked on the live site on 2026-12-20, before this change:

- `/npd` answered 200 with `<meta name="robots" content="index, follow">` and no `X-Robots-Tag`.
- Its canonical was `https://ainpi.dev/npd`.
- It was listed in `sitemap.xml`, at priority 0.6.
- `robots.txt` did not disallow it.
- The layout already emitted `WebSite` JSON-LD with a `SearchAction` to `/npd?q={search_term_string}`, and the page reads `q` on load (`queryToForm` in `src/lib/provider-search-params.ts`). An NPI in `q` opens the profile. A name in `q` with no state or ZIP code gets the page's "needs a state or a ZIP code" message.

So nothing blocked indexing. Whether Google has indexed the page is not known from the repo: the local credentials no longer carry Search Console access (see below).

## What changed

- Title: "NPI lookup and doctor search by name, specialty or place" (the layout appends "| AINPI").
- Description: "Free NPI lookup and provider search over the CMS National Provider Directory. Find doctors and organizations by name, NPI, specialty or ZIP, checked against NPPES."
- A page-level Twitter card, so the page no longer inherits the layout's card about the audit.
- The h1 is now "NPI lookup and provider search".
- Two new sections below the form: "What you can look up", and "How this differs from the NPPES NPI Registry", with a link to the registry.
- A six-question FAQ with matching `FAQPage` JSON-LD. Both are built from one array, `src/data/npd-faq.ts`, so the markup cannot say something the page does not. Its questions:
  - What is an NPI?
  - How do I look up an NPI number?
  - How do I find a doctor's NPI by name?
  - Is this the official NPI registry?
  - What sources does a provider profile check?
  - Is the provider search free?
- `/npd` sitemap priority 0.6 to 0.9.
- The footer link reads "NPI lookup and provider search" (was "NPD search"). Under the homepage search box, a new link reads "Open the full NPI lookup and provider search". The nav label stays "Search", because `tests/components/navbar.test.tsx` pins the six-slot bar.
- Homepage title: "AINPI: NPI lookup and provider data landscape". Its description now opens with the lookup, because the page opens with the search box.
- `/developer` gained a canonical.

Unchanged, on purpose:

- `/provider/[npi]` and `/provider/[npi]/verify` stay `noindex`, disallowed in robots and out of every sitemap. That is a privacy decision.
- `/npd` stays a static shell. The browser runs every search, and nothing is fetched at build or request time.

`tests/app/npd-seo.test.tsx` pins all of the above.

## What Gene does by hand

1. After the deploy, Search Console for `sc-domain:ainpi.dev`, Sitemaps: resubmit `https://ainpi.dev/sitemap.xml`.
2. URL Inspection on `https://ainpi.dev/npd`: check the indexed state, then Request indexing.
3. Two to four weeks later, check Performance for the target queries, filtered to `/npd`.

Local Search Console reads need `webmasters.readonly` on the ADC token, which it no longer carries. Re-authorizing replaces the ADC that BigQuery uses, so it is Gene's call.

## What not to expect

- Google shows FAQ rich results only for well-known government and health sites (since August 2023). The `FAQPage` markup helps Google read the page, but it will probably not show as expandable questions in results.
- Google retired the sitelinks search box in November 2024. The `SearchAction` is harmless and stays, but it is no longer a ranking lever.
- `/find` and `/provider-search` overlap with `/npd` on "doctor search", and neither sets a canonical. If Search Console shows them competing for the same queries, give each a canonical and cross-link them, or merge them.

## Later: ads or a paid tier

Not committed, and nothing here builds either.

- **Google Ads.** `/npd` is ready as a landing page: one canonical, a clear h1, no login. Ads would need a conversion event. Today the site runs Vercel Analytics and Speed Insights and no ad tags. Adding ad or tracking scripts needs a privacy page update first.
- **Paid tier.** Anonymous use is rate limited per minute and per day (`TIERS.anonymous` in `src/lib/rate-limit.ts`). Keyed API callers already have their own tiers and a 14-day trial (`/trial`). The FAQ says the search is free today and does not promise it always will be. If a paid tier ships, change that answer in `src/data/npd-faq.ts` in the same commit.
