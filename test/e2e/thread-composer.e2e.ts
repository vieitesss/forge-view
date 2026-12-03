import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

// An Item is where the composer lives, and an Item comes from a Tracked Repository: the default run
// tracks none, so this check needs E2E_REPOS like the browser checks in home.e2e.ts.
const repos = (process.env.E2E_REPOS ?? '').split(',').map((repo) => repo.trim()).filter(Boolean);

/** The prompt box's own height, and whether its text scrolls inside it instead of fitting. */
const measure = () => {
  const input = document.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  if (!input) return null;
  return {
    height: input.getBoundingClientRect().height,
    fits: input.scrollHeight <= input.clientHeight,
  };
};

test('the composer opens one line tall, the same as after text is typed and deleted', async ({ app, browser, screen }) => {
  test.skip(repos.length === 0, 'E2E_REPOS names no repository to open an Item from');

  // A Tracked Repository lists its Items: the first one is as good as any, and it has no Thread yet,
  // so its panel opens folded, the owner's own way in.
  await app.open(`/repo/${repos[0]}`);
  const item = browser.locator("a.item-ref").first();
  await item.waitFor();
  const href = await item.getAttribute('href');
  await app.open(href ?? '/');

  await screen.getByRole('button', 'Open the Thread', { visible: true }).tap();
  const opened = await browser.evaluate(measure);

  // A character grows the box from its text, and deleting it is the state the owner wants: one line.
  const input = screen.getByLabel('Ask the Thread about this Item');
  await input.fill('f');
  await input.press('Backspace');
  const deleted = await browser.evaluate(measure);

  expect(opened?.fits).toBe(true);
  expect(deleted?.fits).toBe(true);
  expect(opened?.height).toBe(deleted?.height);
});
