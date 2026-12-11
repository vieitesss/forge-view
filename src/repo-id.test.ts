import { expect, test } from "bun:test";

import { foldRepo, parseItemText, parseRepo, repoId } from "./repo-id.ts";

const longOwner = `${"a".repeat(39)}-b`;

test("parseRepo accepts GitHub owner/name pairs and folds case for identity", () => {
  const valid: Array<[string, { id: string; owner: string; name: string }]> = [
    ["prefapp/claims", { id: "prefapp/claims", owner: "prefapp", name: "claims" }],
    ["Prefapp/Claims", { id: "prefapp/claims", owner: "Prefapp", name: "Claims" }],
    ["PREFAPP/CLAIMS", { id: "prefapp/claims", owner: "PREFAPP", name: "CLAIMS" }],
    ["firestartr-pro/firestartr", { id: "firestartr-pro/firestartr", owner: "firestartr-pro", name: "firestartr" }],
    ["owner/Repo.name_1", { id: "owner/repo.name_1", owner: "owner", name: "Repo.name_1" }],
    ["owner/.github", { id: "owner/.github", owner: "owner", name: ".github" }],
  ];
  for (const [text, expected] of valid) {
    expect(parseRepo(text)).toEqual({ ...expected, display: text });
  }
});

test("parseRepo returns null for anything that is not exactly owner/name", () => {
  const invalid = [
    "",
    "owner",
    "/repo",
    "owner/",
    "a/b/c",
    "owner/repo/",
    " owner/repo",
    "owner/repo ",
    "owner /repo",
    "owner/re po",
    "../x",
    "../..",
    "foo/..",
    "./.",
    ".",
    "..",
    "-owner/repo",
    "owner-/repo",
    "own--er/repo",
    "own.er/repo",
    "owner/repo:1",
    `${longOwner}/repo`,
    `owner/${"a".repeat(101)}`,
  ];
  for (const text of invalid) {
    expect(parseRepo(text)).toBeNull();
  }
});

test("repoId is the folded id, and throws where parseRepo returns null", () => {
  expect(repoId("Prefapp/Claims")).toBe("prefapp/claims");
  expect(() => repoId("../x")).toThrow('not an owner/name pair: "../x"');
});

test("foldRepo folds any repository text the same way, valid or not", () => {
  expect(foldRepo("Prefapp/Claims")).toBe("prefapp/claims");
  expect(foldRepo("Some_Owner/Odd.Repo")).toBe("some_owner/odd.repo");
});

test("parseItemText reads an Item out of `owner/name#number`, the ownerless `name#number`, and a GitHub link", () => {
  expect(parseItemText("prefapp/claims#12")).toEqual({ repo: "prefapp/claims", number: 12 });
  expect(parseItemText("  PrefApp/Claims#12  ")).toEqual({ repo: "prefapp/claims", number: 12 });
  // The ownerless form Search narrows a repository by: nothing to fold, and no owner to report.
  expect(parseItemText("claims#12")).toEqual({ repo: "claims", number: 12 });
  expect(parseItemText("https://github.com/PrefApp/Claims/issues/12")).toEqual({ repo: "prefapp/claims", number: 12 });
  expect(parseItemText("http://github.com/prefapp/claims/pull/12/files?diff=split")).toEqual({ repo: "prefapp/claims", number: 12 });
  // The number is whatever was written: only the caller knows what it can ask for.
  expect(parseItemText("prefapp/claims#0")).toEqual({ repo: "prefapp/claims", number: 0 });
});

test("parseItemText returns null for text that names no Item", () => {
  const invalid = [
    "",
    "prefapp/claims",
    "prefapp/claims 12",
    "#12",
    "prefapp/claims#",
    "prefapp#12#3",
    "https://github.com/prefapp/claims",
    "https://github.com/prefapp/claims/issues/x",
    "https://gitlab.com/prefapp/claims/issues/12",
  ];
  for (const text of invalid) expect(parseItemText(text)).toBeNull();
});
