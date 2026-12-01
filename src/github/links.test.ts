import { expect, test } from "bun:test";
import { linksOf, parseLinks } from "./links.ts";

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

test("a Closing Link wins over the plain Link to the same target", () => {
  const links = linksOf(
    "Closes #21, relates to #22 and other/tools#23.",
    self.repo,
    self.number,
    [{ repo: "acme/widgets", number: 21 }],
  );

  expect(links).toEqual([
    { repo: "acme/widgets", number: 21, closing: true },
    { repo: "acme/widgets", number: 22, closing: false },
    { repo: "other/tools", number: 23, closing: false },
  ]);
});

test("a Closing Link GitHub recorded without any body text is still a Link", () => {
  const links = linksOf("", self.repo, self.number, [{ repo: "acme/widgets", number: 9 }]);

  expect(links).toEqual([{ repo: "acme/widgets", number: 9, closing: true }]);
});
