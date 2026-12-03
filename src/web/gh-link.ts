// The page's own GitHub link: the one link ⌘⇧Y copies (client/copy-link.ts). One constant, so the
// four places that render it keep the marker, the tooltip and the key hint the same.

import { raw, type SafeHtml } from "./html.ts";

/** The attributes on the page's GitHub link: how the chord finds it, and what hovering it says. */
export const GH_LINK_ATTRS: SafeHtml = raw(
  `data-gh-link title="Copy GitHub link (⌘⇧Y)" aria-keyshortcuts="Meta+Shift+Y Control+Shift+Y"`,
);
