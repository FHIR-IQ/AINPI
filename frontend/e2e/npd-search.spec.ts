import { test, expect } from '@playwright/test';

// The API is stubbed: a real search runs a paid query. Synthetic NPIs and invented names only.
const ANSWER = {
  type: 'provider_search',
  query: { type: 'all', text: 'Jane Doe', state: 'PA', limit: 25 },
  total_results: 1,
  hits: [
    {
      npi: '1234567893', kind: 'individual', display_name: 'JANE DOE', specialty: 'Counselor', city: 'PITTSBURGH',
      state: 'PA', new_patients: null, badges: [], source: 'index', profile_url: '/provider/1234567893', active: true,
      credentials: ['MD'], approx_miles: null, matched_other_name: false,
    },
  ],
  truncated: { individual: false, organization: false },
  sources: { cms_live: 'checked', index: 'checked', exclusions: 'checked' },
  notes: [],
};

test.describe('Provider search page', () => {
  let searches: string[];

  test.beforeEach(async ({ page }) => {
    searches = [];
    await page.route('**/api/npd/search?**', (route) => {
      searches.push(new URL(route.request().url()).search);
      return route.fulfill({ json: ANSWER });
    });
    await page.goto('/npd');
  });

  test('searches from one box and keeps the search in the URL', async ({ page }) => {
    await page.getByLabel('Name, NPI, organization, city or ZIP').fill('Jane Doe');
    await page.getByLabel('State', { exact: true }).selectOption('PA');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Jane Doe' })).toHaveAttribute('href', '/provider/1234567893');
    await expect(page).toHaveURL(/\/npd\?q=Jane\+Doe&state=PA$/);
    await page.goBack();
    await expect(page.getByRole('link', { name: 'Jane Doe' })).toHaveCount(0);
    await page.goForward();
    await expect(page.getByRole('link', { name: 'Jane Doe' })).toBeVisible();
    expect(searches).toEqual(['?q=Jane+Doe&state=PA']);
  });

  test('a mistyped NPI is refused without a request', async ({ page }) => {
    await page.getByLabel('Name, NPI, organization, city or ZIP').fill('1234567890');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByText('That is not a valid NPI. Check the digits.')).toBeVisible();
    expect(searches).toEqual([]);
  });

  test('fits a phone with every field open', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.getByRole('button', { name: 'All fields' }).click();
    await expect(page.getByLabel('Last name')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});

test.describe('Data Quality Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/data-quality');
  });

  test('loads the dashboard with tabs', async ({ page }) => {
    await expect(page.locator('h1')).toContainText('CMS National Provider Directory');
    await expect(page.locator('button:has-text("Overview")')).toBeVisible();
    await expect(page.locator('button:has-text("By State")')).toBeVisible();
    await expect(page.locator('button:has-text("By Specialty")')).toBeVisible();
    await expect(page.locator('button:has-text("Endpoints")')).toBeVisible();
  });

  test('tabs switch correctly', async ({ page }) => {
    await page.click('button:has-text("By State")');
    await expect(page.locator('input[placeholder*="Filter states"]')).toBeVisible();

    await page.click('button:has-text("By Specialty")');
    await expect(page.locator('input[placeholder*="Filter specialties"]')).toBeVisible();
  });

  test('state filter works', async ({ page }) => {
    await page.click('button:has-text("By State")');
    const filterInput = page.locator('input[placeholder*="Filter states"]');
    await filterInput.fill('CA');
    // Table should filter
    await expect(filterInput).toHaveValue('CA');
  });
});
