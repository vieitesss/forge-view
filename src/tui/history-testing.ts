// Shared fixtures for the tests that draw a History: the History tab's own and the Item page's. The
// test files import these instead of copying them.

import { spyOn } from "bun:test";
import * as tui from "tui";

import { ago, DAY, HOUR, MINUTE } from "../fixtures.ts";
import type { Comment, Commit, Review } from "../github/index.ts";
import type { HistorySource } from "../history.ts";
import * as proseBody from "./body.ts";

/** The PR's head commit: the last one the detail carries, as GitHub lists them oldest first. */
export const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

export const commit = (oid: string): Commit => ({
  oid,
  abbreviatedOid: oid.slice(0, 7),
  headline: "Fix the thing",
  author: "owner",
  committedDate: ago(6 * MINUTE),
  url: `https://github.com/acme/busy/commit/${oid}`,
});

/** One comment, on the Item or in a thread: the History lists both the same way. */
export const said = (url: string, at: string, body: string, extra: Partial<Comment> = {}): Comment => ({
  author: "alambike",
  body,
  bodyHTML: "",
  createdAt: at,
  url: `https://github.com/acme/busy/pull/7#${url}`,
  path: null,
  line: null,
  reviewId: null,
  ...extra,
});

/** One review with a body, and the state GitHub reports for it. */
export const reviewed = (id: string, at: string, state: Review["state"], body: string, author = "alambike"): Review => ({
  id,
  author,
  body,
  bodyHTML: "",
  state,
  submittedAt: at,
  url: `https://github.com/acme/busy/pull/7#${id}`,
});

/** One review thread, as GitHub hands it over: its comments oldest first. */
export const comments = (at: string, body: string, path: string | null, line: number | null, extra: Partial<Comment> = {}): Comment =>
  said(`thread-${path}-${line}-${at}`, at, body, { path, line, ...extra });

/**
 * The History the sketch draws: a commit, a comment, a review with a body and a thread it started, and
 * a second, resolved thread that no review in the list claims.
 */
export const sketchHistory = (): HistorySource => ({
  commits: [{ ...commit(HEAD), headline: "test(github): cover two installations refreshing at once", committedDate: ago(2 * HOUR) }],
  comments: [said("issuecomment-1", ago(2 * DAY), "Hit this twice in prod this week.", { author: "rgarcia-prefapp" })],
  reviews: [reviewed("pullrequestreview-1", ago(5 * HOUR), "CHANGES_REQUESTED", "A second 401 must not be swallowed.")],
  reviewThreads: [
    {
      resolved: false,
      outdated: false,
      path: "src/github/app/auth.ts",
      line: 42,
      originalLine: 42,
      startLine: null,
      originalStartLine: null,
      diffSide: "RIGHT",
      originalCommit: null,
      comments: [
        comments(ago(6 * HOUR), "Should this lock be per installation?", "src/github/app/auth.ts", 42, { reviewId: "pullrequestreview-1" }),
        comments(ago(6 * HOUR - MINUTE), "Yes, keyed by installation id now.", "src/github/app/auth.ts", 42, { author: "owner", reviewId: "pullrequestreview-1" }),
      ],
    },
    {
      resolved: true,
      outdated: true,
      path: "src/provisioner/client.ts",
      line: 88,
      originalLine: 88,
      startLine: null,
      originalStartLine: null,
      diffSide: "RIGHT",
      originalCommit: null,
      comments: [comments(ago(3 * DAY), "Is this still needed?", "src/provisioner/client.ts", 88)],
    },
  ],
});

/** The work a frame asks for on prose: how many bodies it turned from HTML into Markdown, and how
 * many it laid out. Every Markdown cache draws through `tui`'s `createMarkdown`, so counting its
 * `lines` counts what each cache lays out, with no seam inside the screen. */
export function proseWork() {
  const conversions = spyOn(proseBody, "htmlToMarkdown");
  const render = tui.createMarkdown;
  const sources: string[] = [];
  const layouts = spyOn(tui, "createMarkdown").mockImplementation((styles, theme) => {
    const markdown = render(styles, theme);
    return {
      ...markdown,
      lines: (source: string, columns: number) => {
        sources.push(source);
        return markdown.lines(source, columns);
      },
    };
  });
  return {
    conversions: () => conversions.mock.calls.length,
    layouts: () => sources.length,
    laid: (source: string) => sources.filter((laid) => laid === source).length,
    restore: () => {
      conversions.mockRestore();
      layouts.mockRestore();
    },
  };
}
