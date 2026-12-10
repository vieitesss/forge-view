import { expect, test } from "bun:test";
import type { LinkTarget } from "./types.ts";
import { linksOf, parseLinks, withTextLinks } from "./links.ts";

const self = { repo: "acme/widgets", number: 7 };

test("finds bare, cross-repo and full-URL references", () => {
  const body = [
    "Relates to #12.",
    "Also acme/widgets#13 and other/tools#14.",
    "See https://github.com/other/tools/issues/15 and https://github.com/acme/widgets/pull/16.",
    "Duplicate #12 and https://github.com/other/tools/pull/15.",
  ].join("\n");

  expect(parseLinks(body, self.repo, self.number)).toEqual([
    { repo: "acme/widgets", number: 12 },
    { repo: "acme/widgets", number: 13 },
    { repo: "other/tools", number: 14 },
    { repo: "other/tools", number: 15 },
    { repo: "acme/widgets", number: 16 },
  ]);
});

test("leaves the Item itself out of its own Links", () => {
  expect(parseLinks("fixes #7 and acme/widgets#7 for acme/widgets", self.repo, self.number)).toEqual([]);
});

/** What GitHub recorded about the Item, beyond what its text says. */
const recorded = (
  closing: LinkTarget[] = [],
  subIssues: LinkTarget[] = [],
  parent: LinkTarget | null = null,
): { closing: LinkTarget[]; subIssues: LinkTarget[]; parent: LinkTarget | null } => ({ closing, subIssues, parent });

test("a Closing Link wins over the plain Link to the same target", () => {
  const links = linksOf(
    "Closes #21, relates to #22 and other/tools#23.",
    self.repo,
    self.number,
    recorded([{ repo: "acme/widgets", number: 21 }]),
  );

  expect(links).toEqual([
    { repo: "acme/widgets", number: 21, kind: "closing" },
    { repo: "acme/widgets", number: 22, kind: "mention" },
    { repo: "other/tools", number: 23, kind: "mention" },
  ]);
});

test("a Closing Link GitHub recorded without any body text is still a Link", () => {
  const links = linksOf("", self.repo, self.number, recorded([{ repo: "acme/widgets", number: 9 }]));

  expect(links).toEqual([{ repo: "acme/widgets", number: 9, kind: "closing" }]);
});

test("a reference only a comment writes is a plain Link, and a comment never downgrades a Closing Link", () => {
  const links = withTextLinks(
    linksOf("Closes #21.", self.repo, self.number, recorded([{ repo: "acme/widgets", number: 21 }])),
    ["It still closes #21, and #31 is next.", "Again #31."],
    self.repo,
    self.number,
  );

  expect(links).toEqual([
    { repo: "acme/widgets", number: 21, kind: "closing" },
    { repo: "acme/widgets", number: 31, kind: "mention" },
  ]);
});

test("a sub-issue Link points at the sub-issue, and the child's own Link at its parent", () => {
  const links = linksOf(
    "",
    self.repo,
    self.number,
    recorded([], [{ repo: "acme/widgets", number: 8 }], { repo: "acme/widgets", number: 2 }),
  );

  expect(links).toEqual([
    { repo: "acme/widgets", number: 8, kind: "sub-issue" },
    { repo: "acme/widgets", number: 2, kind: "parent" },
  ]);
});

test("a sub-issue Link beats a mention of the same target, whichever comes first", () => {
  const subIssues = [{ repo: "acme/widgets", number: 8 }];

  expect(linksOf("Relates to #8.", self.repo, self.number, recorded([], subIssues))).toEqual([
    { repo: "acme/widgets", number: 8, kind: "sub-issue" },
  ]);
  expect(linksOf("Relates to #8.", self.repo, self.number, recorded([], [], { repo: "acme/widgets", number: 8 }))).toEqual([
    { repo: "acme/widgets", number: 8, kind: "parent" },
  ]);
});

test("a Closing Link beats a sub-issue Link to the same target", () => {
  const links = linksOf(
    "",
    self.repo,
    self.number,
    recorded([{ repo: "acme/widgets", number: 8 }], [{ repo: "acme/widgets", number: 8 }], { repo: "acme/widgets", number: 8 }),
  );

  expect(links).toEqual([{ repo: "acme/widgets", number: 8, kind: "closing" }]);
});

test("a comment never downgrades a sub-issue Link", () => {
  const links = withTextLinks(
    linksOf("", self.repo, self.number, recorded([], [{ repo: "acme/widgets", number: 8 }])),
    ["It breaks #8 down.", "Still #8."],
    self.repo,
    self.number,
  );

  expect(links).toEqual([{ repo: "acme/widgets", number: 8, kind: "sub-issue" }]);
});

test("a sub-issue relation never makes an Item its own Link", () => {
  const links = linksOf(
    "",
    self.repo,
    self.number,
    recorded([], [{ repo: "acme/widgets", number: 7 }], { repo: "acme/widgets", number: 7 }),
  );

  expect(links).toEqual([]);
});

test("a 200k-character unbroken token is scanned in linear time", () => {
  // Four times the token, about four times the work: a scan that looked back over the token took
  // sixteen. Both sizes are measured in the same rounds so a slow moment lands on both, and each
  // is the fastest of its runs, so neither is a machine's worst frame.
  let short = Infinity;
  let long = Infinity;
  for (let run = 0; run < 5; run++) {
    for (const chars of [200_000, 800_000]) {
      const body = `${"a".repeat(chars)} #42`;
      const started = performance.now();
      parseLinks(body, self.repo, self.number);
      const took = performance.now() - started;
      if (chars === 200_000) short = Math.min(short, took);
      else long = Math.min(long, took);
    }
  }

  expect(parseLinks(`${"a".repeat(200_000)} #42`, self.repo, self.number)).toEqual([{ repo: "acme/widgets", number: 42 }]);
  expect(long / short).toBeLessThan(8);
});

test("a reference inside inline code or a fenced block is not a Link", () => {
  const body = ["See `#12` and `acme/widgets#13` for details.", "```ts", "// #14", "const x = acme/widgets#15;", "```", "Then #16."].join("\n");

  expect(parseLinks(body, self.repo, self.number)).toEqual([{ repo: "acme/widgets", number: 16 }]);
});

test("only a GitHub issue or PR URL is a Link, and one URL yields one Link", () => {
  const body = [
    "https://example.com/foo/bar#12 and https://example.com/page#42",
    "plus https://github.com/other/tools/pull/15#99 and https://github.com/other/tools/pull/15.",
  ].join("\n");

  expect(parseLinks(body, self.repo, self.number)).toEqual([{ repo: "other/tools", number: 15 }]);
});

test("a markdown-wrapped GitHub URL is a Link", () => {
  const body = "Fixes it, see [the fix](https://github.com/other/tools/pull/12).";

  expect(parseLinks(body, self.repo, self.number)).toEqual([{ repo: "other/tools", number: 12 }]);
});

test("a hex colour written as a value is not a Link", () => {
  expect(parseLinks("color: #123456;", self.repo, self.number)).toEqual([]);
  // A reference is still read after a colon, where prose writes one.
  expect(parseLinks("Related: #12", self.repo, self.number)).toEqual([{ repo: "acme/widgets", number: 12 }]);
});

test("a token that is neither a bare reference nor a repository is not a Link", () => {
  const body = "foo#12, host/acme/widgets#13, acme/#14 and use#15.";

  expect(parseLinks(body, self.repo, self.number)).toEqual([]);
});
