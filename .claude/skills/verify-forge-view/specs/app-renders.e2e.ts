import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

// What `fvv selftest` runs: the website lane stages a spec, the e2e runner starts a private app on
// an OS-picked port, and a screenshot lands in the evidence dir. It asserts only that the app draws,
// so it does not depend on what GitHub holds today; pass E2E_REPOS to give it real data.
test('the website draws Home with its sidebar', async ({ app, browser }) => {
  await app.open('/');
  const sidebar = browser.locator('#sidebar');
  await sidebar.waitFor({ state: 'attached', timeout: 60_000 });
  await app.screenshot('01-home');

  expect(await sidebar.count()).toBe(1);
  expect(await browser.locator('#main').count()).toBe(1);
});
