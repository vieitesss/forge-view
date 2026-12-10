// The TUI's half-typed `g`: `gg` names an end of a list or a patch, a lone `g` waits for its second,
// and any other key forgets it. The four screens that answer it — the list, the Item page, the Diff
// on the page's Diff tab, and Search — all take their answer from here, so they finish, hold and
// forget the chord on the same keys. The list and the page keep one of these; Search holds the `g`
// in its own state and feeds the rule below.

import type { Key } from "tui";

/**
 * What one key was to a half-typed `g`: the `g` that completed `gg`, the lone `g` that now waits for
 * its second, the key that followed a lone `g` — the chord's second, though not a `g` — or a key with
 * no chord to forget.
 */
export type ChordAnswer = "gg" | "held" | "second" | null;

/** A `g` that's held, and the key fed to it: the held `g` after the key, and what the key was. */
export interface FedChord {
  held: boolean;
  answer: ChordAnswer;
}

/**
 * The chord's rule, as a pure function of the held `g` and one key: a plain `g` starts a chord or, on
 * the second one, completes `gg`; every other key forgets the chord, and is its "second" if one was
 * waiting. Modifiers make another key: `ctrl-g` is not the `g` a chord takes.
 */
export function feedChord(held: boolean, key: Key): FedChord {
  const g = !key.ctrl && !key.alt && key.text === "g";
  if (!g) return { held: false, answer: held ? "second" : null };
  return held ? { held: false, answer: "gg" } : { held: true, answer: "held" };
}

/** A `g` that waits for its second, and the keys that feed it. */
export interface GChord {
  /** Feeds one key: what it was to the chord. Every key that is not a plain `g` forgets a half one. */
  feed(key: Key): ChordAnswer;
  /** Whether a `g` waits for its second: what the footer says the keys are on. */
  waiting(): boolean;
  /** Forgets a half `g`, for a key a screen answers without feeding the chord, and for a move. */
  forget(): void;
}

/** A chord no `g` is held in. */
export function gChord(): GChord {
  let held = false;
  return {
    feed(key) {
      const fed = feedChord(held, key);
      held = fed.held;
      return fed.answer;
    },
    waiting: () => held,
    forget: () => {
      held = false;
    },
  };
}
