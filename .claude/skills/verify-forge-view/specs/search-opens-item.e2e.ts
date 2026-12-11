import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

// Proof for features/search.md (copy it to .verify/specs/ to vary it): Search, opened from its sidebar button, finds an Item by its title
// and Enter opens that Item's page. Needs E2E_REPOS (the first repository must have an open PR).
const repo = (process.env.E2E_REPOS ?? '').split(',')[0]?.trim();

test('Search finds an Item by title and Enter opens its page', async ({ app, browser }) => {
  test.skip(!repo, 'E2E_REPOS names no repository');
  await app.open(`/repo/${repo}`);
  const first = browser.locator('a.item-ref').first();
  await first.waitFor({ state: 'attached', timeout: 60_000 });
  const title = (await first.textContent())?.trim() ?? '';
  const href = (await first.getAttribute('href')) ?? '';
  await app.screenshot('01-repo-page');

  await browser.locator('#search-open').tap();
  await browser.locator('#search-input').fill(title);
  await browser.locator('#search-results .title').first().waitFor();
  await app.screenshot('02-search-results');
  await browser.keyboard.press('Enter');
  await browser.waitForURL(`**${href}`);
  await browser.locator('#item-title').waitFor();
  await app.screenshot('03-item-page');

  expect(await browser.url()).toContain(href);
  await expect(browser.locator('#item-title')).toContainText(title);
});
