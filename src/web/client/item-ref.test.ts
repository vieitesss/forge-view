import { expect, test } from "bun:test";

import { parseItemRef } from "./item-ref.ts";

test("an Item reference reads as its repository and its number", () => {
  expect(parseItemRef("acme/app#12")).toEqual({ repo: "acme/app", number: 12 });
});

test("a reference with no # names no Item", () => {
  expect(parseItemRef("acme/app")).toBeNull();
});

test("a number that is not a whole number names no Item", () => {
  expect(parseItemRef("acme/app#twelve")).toBeNull();
  expect(parseItemRef("acme/app#1.5")).toBeNull();
});

test("an empty attribute, or one with no repository, names no Item", () => {
  expect(parseItemRef("")).toBeNull();
  expect(parseItemRef(undefined)).toBeNull();
  expect(parseItemRef("#12")).toBeNull();
});
