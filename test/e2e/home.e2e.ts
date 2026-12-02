import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

const repos = (process.env.E2E_REPOS ?? '').split(',').map((repo) => repo.trim()).filter(Boolean);

test('Home settles: every skeleton is replaced, or the empty state says why', async ({ app, browser }) => {
  await app.open('/');
  if (repos.length === 0) {
    await expect(browser.locator('#home-empty')).toContainText('No Tracked Repositories yet');
    return;
  }
  // The first fetch of a repository goes to GitHub, so a skeleton may stand for a while.
  await expect(browser.locator('.skel')).toHaveCount(0, { timeout: 60_000 });
});
