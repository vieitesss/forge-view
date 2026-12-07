import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Browser } from '@e2e-dev/web';
import { test as base } from '@e2e-dev/web';
import { expect } from 'e2e';
import type config from '../../e2e.config.ts';

/** `services` typed from the config, so a check can seed the very store the app was given. */
const test = base.extend<{}, {}, typeof config>();

// An Item is where the composer lives, and an Item comes from a Tracked Repository: the default run
// tracks none, so these checks need E2E_REPOS like the browser checks in home.e2e.ts.
const repos = (process.env.E2E_REPOS ?? '').split(',').map((repo) => repo.trim()).filter(Boolean);

/** The owner's own seeding script: one Thread record in a store, in a state the panel can show. */
const TRY_THREAD = fileURLToPath(new URL('../../scripts/try-thread.ts', import.meta.url));

/** Writes a Thread into the run's private store, the way the owner seeds one by hand to look at a panel. */
const seed = (db: string, repo: string, number: string, kind: 'empty' | 'open' | 'waiting' | 'failed'): void => {
  const run = spawnSync('bun', [TRY_THREAD, db, repo, number, kind], { encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`seeding ${repo}#${number} as ${kind} failed: ${run.stderr}`);
};

/**
 * The Item the repository's listing holds at `index`. A Thread is seeded onto an Item of the check's
 * own, so these checks never take the Item the composer check opens. The listing's own panes are not
 * all shown at once, so the row is waited for as attached rather than visible: its link is read.
 */
const itemAt = async (browser: Browser, index: number): Promise<{ href: string; number: string }> => {
  const item = browser.locator("a.item-ref").nth(index);
  await item.waitFor({ state: 'attached' });
  const href = await item.getAttribute('href');
  const number = href?.slice(href.lastIndexOf('/') + 1);
  if (!href || !number) throw new Error(`the repository lists no Item at ${index}`);
  return { href, number };
};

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

/**
 * The composer as the page holds it, and the mark only this page load carries: a reload wipes the
 * mark, so the mark says whether a swap in place is what changed the panel.
 */
const composerOf = () => {
  const panel = document.querySelector('#agent-panel');
  const input = document.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  const send = document.querySelector<HTMLButtonElement>("[data-thread-send]");
  return {
    text: input?.value ?? null,
    caret: input?.selectionStart ?? null,
    focused: input !== null && document.activeElement === input,
    sendable: send !== null && !send.disabled,
    state: panel?.getAttribute('data-thread-state') ?? null,
    page: (window as unknown as { kept?: string }).kept ?? null,
  };
};

/** The owner's place in the box: the focus in it, the caret mid-text, and the mark of this page load. */
const typeMidway = () => {
  const input = document.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  input?.focus();
  input?.setSelectionRange(5, 5);
  (window as unknown as { kept?: string }).kept = 'this page';
  return true;
};

test('a Thread moving to idle swaps the panel in place and keeps the composer', async ({ app, browser, screen, services }) => {
  const repo = repos[0] ?? '';
  test.skip(repo === '', 'E2E_REPOS names no repository to open an Item from');

  // A Thread of this check's own, waiting on the owner, so the panel opens on it.
  await app.open(`/repo/${repo}`);
  const item = await itemAt(browser, 1);
  seed(services.store.db, repo, item.number, 'waiting');
  await app.open(item.href);
  await browser.locator('#agent-panel[data-thread-state="waiting"]').waitFor();

  // Halfway through a message when the run ends: text, a caret inside it and the focus in the box.
  await screen.getByLabel('Ask the Thread about this Item').fill('hello world');
  await browser.evaluate(typeMidway);
  const before = await browser.evaluate(composerOf);

  // The Thread moves on in the store, and the page reads the panel again on its own.
  seed(services.store.db, repo, item.number, 'open');
  await browser.locator('#agent-panel[data-thread-state="idle"]').waitFor();
  const after = await browser.evaluate(composerOf);

  // The send turns from the run's to the owner's, and the box the owner left is the box they get
  // back: the same text, the same caret, the same focus, on the same page load (ADR 0004).
  expect(before).toEqual({ text: 'hello world', caret: 5, focused: true, sendable: false, state: 'waiting', page: 'this page' });
  expect(after).toEqual({ text: 'hello world', caret: 5, focused: true, sendable: true, state: 'idle', page: 'this page' });
});

/**
 * How far the head's Copy session sits from the head's right end: 0 when it is flush with that end
 * and nothing else in the head is to its right, -1 when some other control is, and null when the
 * head or the button is not on the page.
 */
const tailSlack = () => {
  const head = document.querySelector('#agent-panel .thread-head');
  const copy = head?.querySelector('button.thread-copy');
  if (!head || !copy) return null;
  const end = head.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(head).paddingRight || '0');
  const box = copy.getBoundingClientRect();
  const others = [...head.children].filter((one) => one !== copy);
  if (others.length === 0) return null;
  if (others.some((one) => one.getBoundingClientRect().right > box.right)) return -1;
  return Math.round((end - box.right) * 10) / 10;
};

test("the Copy session button sits at the right end of the open panel's head", async ({ app, browser, services }) => {
  const repo = repos[0] ?? '';
  test.skip(repo === '', 'E2E_REPOS names no repository to open an Item from');

  // A Thread with a session, opened: its resume command is the one control the head shows at its right.
  await app.open(`/repo/${repo}`);
  const item = await itemAt(browser, 2);
  seed(services.store.db, repo, item.number, 'open');
  await app.open(item.href);
  const copy = browser.locator('#agent-panel .thread-head button.thread-copy[data-thread-copy="claude --resume session-abc123"]');
  await copy.waitFor();

  // Its right edge is the head's right end, nothing of the head's is right of it, and it reads
  // Copy session rather than the command it copies.
  await expect.poll(() => browser.evaluate(tailSlack)).toBe(0);
  await expect(copy).toHaveText('Copy session');
});
