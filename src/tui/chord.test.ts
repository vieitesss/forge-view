import { expect, test } from "bun:test";
import type { Key } from "tui";

import { gChord } from "./chord.ts";

/** A key as the terminal sends one: the character it types, and the modifiers the chord reads. */
const key = (text: string, held: { ctrl?: boolean; alt?: boolean } = {}): Key => ({
  name: text.length === 1 ? "char" : "enter",
  text,
  base: text,
  event: "press",
  ctrl: held.ctrl ?? false,
  alt: held.alt ?? false,
  shift: false,
  alone: true,
});

test("a second g completes gg, a lone g waits for its second, and any other key forgets it", () => {
  const chord = gChord();
  expect(chord.feed(key("g"))).toBe("held");
  expect(chord.waiting()).toBe(true);
  expect(chord.feed(key("g"))).toBe("gg");
  expect(chord.waiting()).toBe(false);

  // A key between the two gs forgets the first, and stands as the chord's second without being one.
  chord.feed(key("g"));
  expect(chord.feed(key("o"))).toBe("second");
  expect(chord.waiting()).toBe(false);
  // With no g held, a key has no chord to answer for.
  expect(chord.feed(key("o"))).toBeNull();

  // Modifiers make another key: `ctrl-g` is not the `g` a chord takes.
  chord.feed(key("g"));
  expect(chord.feed(key("g", { ctrl: true }))).toBe("second");
  expect(chord.waiting()).toBe(false);
});

test("a forgotten g is no longer waiting, and a g held for a key fed elsewhere completes there", () => {
  const chord = gChord();
  chord.feed(key("g"));
  chord.forget();
  expect(chord.waiting()).toBe(false);
  // The forgotten chord starts no `gg` with the next `g`.
  expect(chord.feed(key("g"))).toBe("held");

  // A page that kept a `g` for its own chord holds one here: the `g` it hands over completes it.
  chord.forget();
  chord.arm();
  expect(chord.waiting()).toBe(true);
  expect(chord.feed(key("g"))).toBe("gg");
});
