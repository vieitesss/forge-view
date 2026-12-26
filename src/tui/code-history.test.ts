import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { RateLimited, type GhRequest, type GhResponse, type GhTransport, type HistoryCommit } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import { createCodeFiles } from "./code-files.ts";
import { createCodeHistory, HISTORY_TITLE } from "./code-history.ts";
import { paneLog } from "./encode.ts";
import { palette } from "./palette.ts";
import type { RefreshPoller } from "./screen.ts";

const commitOf = (oid: string, headline: string, author: string | null, committedDate: string): HistoryCommit => ({
  oid,
  abbreviatedOid: oid.slice(0, 7),
  headline,
  author,
  committedDate,
  url: `https://github.com/acme/busy/commit/${oid}`,
  message: headline,
  pullRequest: null,
});

const manyCommits = (count: number, from = 1): HistoryCommit[] =>
  Array.from({ length: count }, (_, index) => {
    const at = from + index;
    return commitOf(at.toString(16).padStart(40, "a"), `Commit ${at}`, "ada", "2026-11-30T22:00:00.000Z");
  });

test("the History pane draws a cached page, moves its cursor with keys and marks its borders", () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  store.putCommitHistory("acme/busy", {
    sha,
    nextCursor: null,
    commits: [
      commitOf(sha, "First subject", "ada", "2026-11-30T22:00:00.000Z"),
      commitOf("c".repeat(40), "Second subject", null, "2026-11-30T23:00:00.000Z"),
      commitOf("d".repeat(40), "Third subject", "grace", "2026-11-30T23:54:00.000Z"),
    ],
  });
  const history = createCodeHistory({
    store,
    repo: "acme/busy",
    poller: {} as unknown as RefreshPoller,
    clock,
    redraw: () => {},
  });
  history.sync(sha, false);
  expect(HISTORY_TITLE.words).toBe("History");
  const app = createTestApp({
    columns: 60,
    rows: 5,
    view: (frame) => {
      history.draw(frame, { x: 0, y: 0, columns: 56, rows: 4 }, paneLog(), null, true);
    },
    keys: (key) => history.key(key),
  });
  app.settle();

  expect(app.screen().join("\n")).toContain("H History");
  expect(history.url()).toBe(`https://github.com/acme/busy/commit/${sha}`);
  expect(app.screen().join("\n")).toContain("a1b2c3d  First subject");
  expect(app.screen().join("\n")).toContain("2h ago");
  expect(app.cell(1, 1).bg).toBe(palette().focusBg);
  expect(app.screen()[2] ?? "").toContain("ghost");

  app.press("j");
  expect(app.cell(1, 1).bg).not.toBe(palette().focusBg);
  expect(history.url()).toBe(`https://github.com/acme/busy/commit/${"c".repeat(40)}`);
  app.press("d");
  expect(app.cell(1, 2).bg).toBe(palette().focusBg);
  app.press("u");
  expect(app.cell(1, 1).bg).toBe(palette().focusBg);
  app.press("G");
  expect(app.cell(1, 2).bg).toBe(palette().focusBg);
  expect(history.top()).toBe(true);
  app.resize(60, 5);
  expect(app.cell(1, 1).bg).toBe(palette().focusBg);
  history.clear();
  expect(history.url()).toBeNull();
  app.resize(60, 5);
  expect(app.screen().join("\n")).toContain("loading…");
});

const rawNode = (commit: HistoryCommit): unknown => ({
  oid: commit.oid,
  abbreviatedOid: commit.abbreviatedOid,
  message: commit.message,
  committedDate: commit.committedDate,
  url: commit.url,
  author: commit.author === null ? null : { name: commit.author, user: { login: commit.author } },
  associatedPullRequests: { nodes: [] },
});

const rateLimitAnswer = (): GhResponse => ({
  status: 429,
  body: JSON.stringify({ message: "API rate limit exceeded" }),
  stderr: "",
  headers: { "retry-after": "60" },
});

const pageAnswer = (commits: readonly HistoryCommit[], nextCursor: string | null = null): GhResponse => ({
  status: 200,
  stderr: "",
  headers: {},
  body: JSON.stringify({
    data: {
      repository: {
        nameWithOwner: "acme/busy",
        object: {
          history: { pageInfo: { hasNextPage: nextCursor !== null, endCursor: nextCursor }, nodes: commits.map(rawNode) },
        },
      },
    },
  }),
});

const poller = { status: () => ({ backedOffUntil: null }) } as unknown as RefreshPoller;

const fakePoller = () => {
  const state = { backedOffUntil: null as Date | null, backOffs: [] as RateLimited[] };
  return {
    state,
    poller: {
      status: () => ({ backedOffUntil: state.backedOffUntil }),
      backOff: (failure: RateLimited) => {
        state.backOffs.push(failure);
        state.backedOffUntil = failure.resetAt;
      },
    } as unknown as RefreshPoller,
  };
};

const flush = async (): Promise<void> => {
  for (let step = 0; step < 4; step += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

const paneApp = (history: ReturnType<typeof createCodeHistory>) =>
  createTestApp({
    columns: 60,
    rows: 5,
    view: (frame) => {
      history.draw(frame, { x: 0, y: 0, columns: 56, rows: 4 }, paneLog(), null, true);
    },
    keys: (key) => history.key(key),
  });

test("the author shows with exactly 20 columns left for the subject, and not with 19", () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "a".repeat(40);
  store.putCommitHistory("acme/busy", {
    sha,
    nextCursor: null,
    commits: [commitOf(sha, "Twenty char subject!", "ada", "2026-11-30T22:00:00.000Z")],
  });
  const history = createCodeHistory({
    store,
    repo: "acme/busy",
    poller: {} as unknown as RefreshPoller,
    clock,
    redraw: () => {},
  });
  history.sync(sha, false);
  const drawAt = (columns: number): string => {
    const app = createTestApp({
      columns,
      rows: 4,
      view: (frame) => history.draw(frame, { x: 0, y: 0, columns, rows: 3 }, paneLog(), null, true),
      keys: () => false,
    });
    app.settle();
    return app.screen().join("\n");
  };

  // 2h ago is 6 columns; sha and its gaps 9; the age gap 1; a 1-column border each side.
  const twenty = drawAt(43);
  expect(twenty).toContain("Twenty char subject!");
  expect(twenty).toContain("ada");
  expect(twenty).toContain("2h ago");
  const nineteen = drawAt(42);
  expect(nineteen).toContain("Twenty char subject!");
  expect(nineteen).not.toContain("ada");
});

test("a cached page from an older head draws at once, and the head's page replaces it keeping the cursor", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const oldSha = "1".repeat(40);
  const newSha = "2".repeat(40);
  const oldFirst = commitOf("a".repeat(40), "Old first", "ada", "2026-11-30T22:00:00.000Z");
  const middle = commitOf("b".repeat(40), "Middle subject", null, "2026-11-30T23:00:00.000Z");
  store.putCommitHistory("acme/busy", { sha: oldSha, nextCursor: null, commits: [oldFirst, middle] });
  const newHead = commitOf("e".repeat(40), "New head", "grace", "2026-11-30T23:54:00.000Z");
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return pageAnswer([newHead, middle]);
  };
  const history = createCodeHistory({ store, repo: "acme/busy", poller, clock, redraw: () => {}, githubTransport: transport });
  history.sync(newSha, false);
  const app = paneApp(history);
  app.settle();
  expect(app.screen().join("\n")).toContain("Old first");
  app.press("j");
  expect(app.cell(1, 2).bg).toBe(palette().focusBg);

  history.readAfterTree(newSha);
  await flush();
  app.resize(60, 5);
  expect(requests).toHaveLength(1);
  expect((JSON.parse(requests[0]!.body ?? "") as { variables: { sha: string; after: string | null } }).variables).toMatchObject({ sha: newSha, after: null });
  expect(app.screen().join("\n")).toContain("New head");
  expect(app.screen().join("\n")).not.toContain("Old first");
  expect(app.cell(1, 2).bg).toBe(palette().focusBg);
  history.readAfterTree(newSha);
  history.sync(newSha, false);
  expect(requests).toHaveLength(1);
  expect(store.getCommitHistory("acme/busy")?.value.sha).toBe(newSha);
});

test("a failed first page says why in the pane, and its next read replaces the message", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "a".repeat(40);
  let calls = 0;
  let response: GhResponse = {
    status: 500,
    body: JSON.stringify({ message: "Server Error" }),
    stderr: "",
    headers: {},
  };
  const transport: GhTransport = async () => {
    calls += 1;
    return response;
  };
  const history = createCodeHistory({ store, repo: "acme/busy", poller, clock, redraw: () => {}, githubTransport: transport });
  const app = paneApp(history);
  history.sync(sha, false);
  history.readAfterTree(sha);
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(1);
  expect(app.screen().join("\n")).toContain("could not load the history:");

  response = pageAnswer([commitOf(sha, "Recovered subject", "ada", "2026-11-30T22:00:00.000Z")]);
  history.readAfterTree(sha);
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(2);
  expect(app.screen().join("\n")).toContain("Recovered subject");
  expect(app.screen().join("\n")).not.toContain("could not load the history:");
});

test("a first page for a head no longer shown, or a repository untracked meanwhile, is dropped", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const oldSha = "1".repeat(40);
  const newSha = "2".repeat(40);
  const pending: Array<(response: GhResponse) => void> = [];
  const transport: GhTransport = async () => new Promise<GhResponse>((resolve) => pending.push(resolve));
  const history = createCodeHistory({ store, repo: "acme/busy", poller, clock, redraw: () => {}, githubTransport: transport });
  const app = paneApp(history);
  history.sync(oldSha, false);
  history.readAfterTree(oldSha);
  history.sync(newSha, false);
  pending.shift()!(pageAnswer([commitOf(oldSha, "Dropped head", "ada", "2026-11-30T22:00:00.000Z")]));
  await flush();
  app.resize(60, 5);
  expect(app.screen().join("\n")).not.toContain("Dropped head");
  expect(app.screen().join("\n")).toContain("loading…");

  history.clear();
  history.sync(oldSha, false);
  history.readAfterTree(oldSha);
  store.untrack("acme/busy");
  pending.shift()!(pageAnswer([commitOf(oldSha, "Dropped repo", "ada", "2026-11-30T22:00:00.000Z")]));
  await flush();
  app.resize(60, 5);
  expect(app.screen().join("\n")).not.toContain("Dropped repo");
  expect(store.getCommitHistory("acme/busy")).toBeNull();
});

test("a rate-limited first page backs off the poller, says why, and retries once the back-off clears", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "a".repeat(40);
  let calls = 0;
  let response: GhResponse = rateLimitAnswer();
  const transport: GhTransport = async () => {
    calls += 1;
    return response;
  };
  const { state, poller: backing } = fakePoller();
  const history = createCodeHistory({ store, repo: "acme/busy", poller: backing, clock, redraw: () => {}, githubTransport: transport });
  const app = paneApp(history);
  history.sync(sha, false);
  history.readAfterTree(sha);
  await flush();
  app.resize(60, 5);
  expect(app.screen().join("\n")).toContain("could not load the history:");
  expect(state.backOffs).toHaveLength(1);
  expect(state.backedOffUntil).not.toBeNull();
  history.retry(sha);
  await flush();
  expect(calls).toBe(1);

  state.backedOffUntil = null;
  response = pageAnswer([commitOf(sha, "Recovered subject", "ada", "2026-11-30T22:00:00.000Z")]);
  history.retry(sha);
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(2);
  expect(app.screen().join("\n")).toContain("Recovered subject");
  expect(app.screen().join("\n")).not.toContain("could not load the history:");
});

test("a first page sends no request while the poller is backed off", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "a".repeat(40);
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return pageAnswer([commitOf(sha, "After the back-off", "ada", "2026-11-30T22:00:00.000Z")]);
  };
  const { state, poller: backing } = fakePoller();
  state.backedOffUntil = new Date(clock() + 60_000);
  const history = createCodeHistory({ store, repo: "acme/busy", poller: backing, clock, redraw: () => {}, githubTransport: transport });
  const app = paneApp(history);
  history.sync(sha, false);
  history.readAfterTree(sha);
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(0);
  expect(app.screen().join("\n")).toContain("loading…");

  state.backedOffUntil = null;
  history.retry(sha);
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(1);
  expect(app.screen().join("\n")).toContain("After the back-off");
});

test("a next page is read once near the end, shows loading, and stops at the end", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "1".repeat(40);
  store.putCommitHistory("acme/busy", { sha, nextCursor: "page-2", commits: manyCommits(12) });
  const requests: GhRequest[] = [];
  const pending: Array<(response: GhResponse) => void> = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return new Promise<GhResponse>((resolve) => pending.push(resolve));
  };
  const history = createCodeHistory({ store, repo: "acme/busy", poller, clock, redraw: () => {}, githubTransport: transport });
  history.sync(sha, false);
  const app = paneApp(history);
  app.settle();
  expect(app.screen().join("\n")).toContain("Commit 1");
  app.press("j");
  await flush();
  expect(requests).toHaveLength(0);
  expect(app.screen().join("\n")).not.toContain("loading…");
  app.press("j");
  await flush();
  expect(requests).toHaveLength(1);
  expect((JSON.parse(requests[0]!.body ?? "") as { variables: { sha: string; after: string | null } }).variables).toMatchObject({ sha, after: "page-2" });
  expect(app.screen().join("\n")).toContain("loading…");
  pending.shift()!(pageAnswer(manyCommits(1, 13)));
  await flush();
  app.resize(60, 5);
  app.press("G");
  expect(app.screen().join("\n")).toContain("Commit 13");
  expect(app.screen().join("\n")).not.toContain("loading…");
  app.press("G");
  await flush();
  expect(requests).toHaveLength(1);
});

test("a failed next page says why, and moving onto the end again or R retries it", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "1".repeat(40);
  store.putCommitHistory("acme/busy", { sha, nextCursor: "page-2", commits: manyCommits(12) });
  let calls = 0;
  let fail = true;
  const transport: GhTransport = async () => {
    calls += 1;
    if (fail) throw new Error("boom");
    return pageAnswer(manyCommits(1, 13));
  };
  const history = createCodeHistory({ store, repo: "acme/busy", poller, clock, redraw: () => {}, githubTransport: transport });
  history.sync(sha, false);
  const app = paneApp(history);
  app.settle();
  app.press("G");
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(1);
  expect(app.screen().join("\n")).toContain("could not load the history:");
  expect(app.screen().join("\n")).toContain("boom");
  history.retry(sha);
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(2);
  expect(app.screen().join("\n")).toContain("boom");
  fail = false;
  app.press("k");
  await flush();
  expect(calls).toBe(2);
  app.press("j");
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(3);
  app.press("G");
  expect(app.screen().join("\n")).toContain("Commit 13");
  expect(app.screen().join("\n")).not.toContain("could not load the history:");
});

test("a next page sends no request during a back-off, and a rate limit starts it", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "1".repeat(40);
  store.putCommitHistory("acme/busy", { sha, nextCursor: "page-2", commits: manyCommits(12) });
  let calls = 0;
  let response: GhResponse = rateLimitAnswer();
  const transport: GhTransport = async () => {
    calls += 1;
    return response;
  };
  const { state, poller: backing } = fakePoller();
  const history = createCodeHistory({ store, repo: "acme/busy", poller: backing, clock, redraw: () => {}, githubTransport: transport });
  history.sync(sha, false);
  const app = paneApp(history);
  app.settle();
  app.press("G");
  await flush();
  app.resize(60, 5);
  expect(calls).toBe(1);
  expect(state.backOffs).toHaveLength(1);
  expect(state.backedOffUntil).not.toBeNull();
  expect(app.screen().join("\n")).toContain("could not load the history:");
  app.press("j");
  await flush();
  expect(calls).toBe(1);
  state.backedOffUntil = null;
  response = pageAnswer(manyCommits(1, 13));
  history.readAfterTree(sha);
  await flush();
  expect(calls).toBe(2);
  app.resize(60, 5);
  app.press("G");
  expect(app.screen().join("\n")).toContain("Commit 13");
  expect(app.screen().join("\n")).not.toContain("could not load the history:");
});

const headUnderBackOff = async (
  sync: (sha: string, ready: boolean) => void,
  clock: ReturnType<typeof fakeClock>,
  poll: ReturnType<typeof fakePoller>,
  pending: Array<(response: GhResponse) => void>,
): Promise<string> => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  sync(A, true);
  expect(pending).toHaveLength(1);
  poll.state.backedOffUntil = new Date(clock() + 60_000);
  sync(B, true);
  poll.state.backedOffUntil = null;
  sync(A, true);
  await flush();
  expect(pending).toHaveLength(1);
  return A;
};

test("an in-flight first page for a head is kept through a back-off and another head", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const pending: Array<(response: GhResponse) => void> = [];
  const transport: GhTransport = async () => new Promise<GhResponse>((resolve) => pending.push(resolve));
  const poll = fakePoller();
  const history = createCodeHistory({ store, repo: "acme/busy", poller: poll.poller, clock, redraw: () => {}, githubTransport: transport });
  const app = paneApp(history);
  const A = await headUnderBackOff((sha, ready) => history.sync(sha, ready), clock, poll, pending);

  pending.shift()!(pageAnswer([commitOf(A, "Head A", "ada", "2026-11-30T22:00:00.000Z")]));
  await flush();
  app.resize(60, 5);
  expect(app.screen().join("\n")).toContain("Head A");
  expect(pending).toHaveLength(0);
});

test("an in-flight first tree for a head is kept through a back-off and another head", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const pending: Array<(response: GhResponse) => void> = [];
  const transport: GhTransport = async () => new Promise<GhResponse>((resolve) => pending.push(resolve));
  const poll = fakePoller();
  const files = createCodeFiles({ store, repo: "acme/busy", poller: poll.poller, clock, redraw: () => {}, githubTransport: transport });
  const app = createTestApp({
    columns: 60,
    rows: 5,
    view: (frame) => {
      files.draw(frame, { x: 0, y: 0, columns: 56, rows: 4 }, paneLog(), null, true);
    },
    keys: () => false,
  });
  await headUnderBackOff((sha, ready) => files.sync(sha, ready), clock, poll, pending);

  pending.shift()!({
    status: 200,
    body: JSON.stringify({ tree: [{ path: "header.ts", mode: "100644", sha: "f".repeat(40), size: 12 }] }),
    stderr: "",
    headers: {},
  });
  await flush();
  app.resize(60, 5);
  expect(app.screen().join("\n")).toContain("header.ts");
  expect(pending).toHaveLength(0);
});
