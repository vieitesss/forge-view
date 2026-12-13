// The one wrap choice a body's preformatted lines answer, wherever they are drawn: the Overview and
// the Preview share it, so `w` in either place is the choice both keep. `w` turns it, `←`/`→` step
// the code sideways while it is off, and the store holds it for the next body and the next start.

import type { Key } from "tui";

import type { Store } from "../store/index.ts";

/** Whether a body wraps its preformatted lines, kept between runs: `on` or `off`, and anything else
 * — nothing at all on a first run — is on. */
export const WRAP_SETTING = "tui.overview.wrap";

/** How far `←`/`→` step the code sideways with wrapping off: four columns, as the split's own keys
 * step it. */
export const LEFT_STEP = 4;

/** Whether the wrap the store keeps is on: anything but `off` is, so a first run wraps. */
export const wrapOf = (store: Pick<Store, "setting">): boolean => store.setting(WRAP_SETTING) !== "off";

/** What the store keeps of the wrap: on or off, for the next body and the next start. */
export const keepWrap = (store: Pick<Store, "putSetting">, wrap: boolean): void =>
  store.putSetting(WRAP_SETTING, wrap ? "on" : "off");

/** What `w` and `←`/`→` move: whether a body wraps its preformatted lines, and how far its code is
 * stepped sideways while it does not. */
export interface Wrapped {
  wrap: boolean;
  left: number;
  leftmost: number;
}

/**
 * `w` and `←`/`→`, the keys any body with preformatted lines answers the same way: `w` turns its
 * wrapping — preformatted lines wrap as prose does, or are one row each cut at the pane's edge — and
 * the choice is `remember`ed; `←`/`→` step the code four columns sideways while it does not wrap. A
 * wrapped body has nothing off to the side, so the arrows do nothing there, and `arrows` says
 * whether they are this body's at all: a Preview answers them only while the keys are in it. False
 * when the key is neither of the three.
 */
export function keyWrap(body: Wrapped, input: Key, remember: (wrap: boolean) => void, arrows = true): boolean {
  const plain = !input.ctrl && !input.alt;
  if (plain && input.alone && input.text === "w") {
    body.wrap = !body.wrap;
    body.left = 0;
    remember(body.wrap);
    return true;
  }
  if (!arrows || (input.name !== "left" && input.name !== "right")) return false;
  if (!body.wrap) body.left = Math.max(0, Math.min(body.leftmost, body.left + (input.name === "right" ? LEFT_STEP : -LEFT_STEP)));
  return true;
}
