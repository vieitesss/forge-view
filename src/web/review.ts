// A flag as the website draws one: a titled icon, coloured by its tone. Home's PR rows and the Item
// header both draw a PR's review flag, so the icon, the tone and the words are the same on either
// page. Which flag a PR carries is `src/marks.ts`'s; this module only draws it.

import type { Tone } from "../marks.ts";
import { html, type SafeHtml } from "./html.ts";

/** The class a tone is drawn in: the flag family names each tone, but its muted end is `off`. */
const toneClass = (tone: Tone): string => (tone === "muted" ? "off" : tone);

/** The flag's one shape: a titled icon, coloured by its tone. */
export const flag = (tone: Tone, label: string, icon: SafeHtml): SafeHtml =>
  html`<span class="pr-flag ${toneClass(tone)}" title="${label}" role="img" aria-label="${label}">${icon}</span>`;
