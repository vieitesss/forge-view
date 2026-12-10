// The TUI's half-typed `g`: `gg` names an end of a list or a patch, a lone `g` waits for its second,
// and any other key forgets it. The list screen, the Diff and the Item page each keep one, so all
// three answer the chord the same way and forget it on the same keys.

import type { Key } from "tui";

/**
 * What one key was to a half-typed `g`: the `g` that completed `gg`, the lone `g` that now waits for
 * its second, the key that followed a lone `g` — the chord's second, though not a `g` — or a key with
 * no chord to forget.
 */
export type ChordAnswer = "gg" | "held" | "second" | null;

/** A `g` that waits for its second, and the keys that feed it. */
export interface GChord {
  /** Feeds one key: what it was to the chord. Every key that is not a plain `g` forgets a half one. */
  feed(key: Key): ChordAnswer;
  /** Whether a `g` waits for its second: what the footer says the keys are on. */
  waiting(): boolean;
  /** Forgets a half `g`, for a key a screen answers without feeding the chord, and for a move. */
  forget(): void;
  /** Holds a `g` the caller fed another chord: the Item page keeps one `g` for its own chords and the
   * Diff's, and arms the Diff's with the second one. */
  arm(): void;
}

/** A chord no `g` is held in. */
export function gChord(): GChord {
  let held = false;
  return {
    feed(key) {
      const g = !key.ctrl && !key.alt && key.text === "g";
      const second = held;
      held = g && !second;
      if (!g) return second ? "second" : null;
      return second ? "gg" : "held";
    },
    waiting: () => held,
    forget: () => {
      held = false;
    },
    arm: () => {
      held = true;
    },
  };
}
