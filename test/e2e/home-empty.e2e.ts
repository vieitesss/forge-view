import { test as base } from '@e2e-dev/web';
import { expect } from 'e2e';

// Home with nothing on it says what to do next: with no Tracked Repository, a centred block and the
// button that opens Search to track the first one. The run's store starts empty, so these checks
// need E2E_REPOS to leave it that way, as home.e2e.ts needs E2E_REPOS for the other state.
const repos = (process.env.E2E_REPOS ?? '').split(',').map((repo) => repo.trim()).filter(Boolean);

const test = base;
const WHY = 'E2E_REPOS tracks a repository, so Home is not empty';

const title = 'No Tracked Repositories yet';
const sentence = 'Track a GitHub repository to see your PRs and pinned Issues here.';
const track = 'Track a repository';

/**
 * Whether Home's empty block sits on the middle of the column it is drawn in: a block left under
 * the heading is the page this change replaced.
 */
const centred = () => {
  const block = document.querySelector('#home-empty .empty-block');
  const main = document.getElementById('main');
  if (!block || !main) return false;
  const box = block.getBoundingClientRect();
  const column = main.getBoundingClientRect();
  const style = getComputedStyle(main);
  const left = column.left + Number.parseFloat(style.paddingLeft);
  const right = column.right - Number.parseFloat(style.paddingRight);
  return Math.abs((box.left + box.right) / 2 - (left + right) / 2) < 2;
};

test.describe('empty Home', () => {
  test('Home with no Tracked Repository says so in a centred block', async ({ app, browser, screen }) => {
    test.skip(repos.length > 0, WHY);
    await app.open('/');
    await browser.locator('#home-empty .empty-block').waitFor();

    await app.screenshot('01-home-empty-untracked');

    await expect(browser.locator('#home-empty .empty-block h2')).toHaveText(title);
    await expect(browser.locator('#home-empty .empty-block p')).toHaveText(sentence);
    await expect(screen.getByRole('button', track)).toBeVisible();
    await expect.poll(() => browser.evaluate(centred)).toBe(true);
  });

  test('Track a repository opens Search to type owner/name', async ({ app, browser, screen }) => {
    test.skip(repos.length > 0, WHY);
    await app.open('/');
    const input = browser.locator('#search-input');
    await screen.getByRole('button', track).tap();
    await browser.locator('#search-modal[open]').waitFor();

    await app.screenshot('02-search-tracking-placeholder');

    await expect(input).toBeVisible();
    await expect(input).toHaveAttribute('placeholder', 'owner/name to track');
  });
});
