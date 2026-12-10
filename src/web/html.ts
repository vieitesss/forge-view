// The one place HTML is escaped. `html` is a tagged template: every interpolated value is
// escaped unless it is already `SafeHtml` (what `html` itself returns, or what `raw` wraps), so
// forgetting an escape is no longer possible, and escaping twice is not either.
//
// No dependencies, so the browser bundles (client/*.ts, review/overlay.ts) import it too.
//
// What an interpolation renders:
//   string, number, bigint   escaped text
//   SafeHtml                 as is (nested `html`, or `raw` for vetted markup)
//   array                    each element by these same rules, joined with no separator
//   null, undefined, false   nothing. `undefined` must never print as the word "undefined"
//                            (an unknown review state once did); `cond && html`...`` and
//                            `value ?? ...` therefore need no `?: ""` guard.
//   true                     nothing too, like false: a bare boolean is never text.
//
// Join with an array, not `.join("")`: joining turns SafeHtml back into a string, which the
// next template would then escape.

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/**
 * The single escaping function: text in, text safe in element content and in quoted attributes. The
 * one caller outside this file is `web/code.ts`, which builds a code block's token spans by
 * concatenation: a `html` template per run costs twice what the run's own text costs, and there are
 * tens of thousands of them on one Diff.
 */
export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] as string);
}

/** Markup that is safe to emit as is. Only `html` and `raw` make one. */
export class SafeHtml {
  readonly #markup: string;

  constructor(markup: string) {
    this.#markup = markup;
  }

  toString(): string {
    return this.#markup;
  }

  /** A streamed section travels as JSON (`sectionChunk`): it serializes as its markup. */
  toJSON(): string {
    return this.#markup;
  }
}

/** Anything `html` accepts in a `${}`. */
export type Child = string | number | bigint | boolean | null | undefined | SafeHtml | readonly Child[];

function render(child: Child): string {
  if (child instanceof SafeHtml) return child.toString();
  if (child === null || child === undefined || typeof child === "boolean") return "";
  if (Array.isArray(child)) return child.map(render).join("");
  return esc(String(child));
}

/** Template tag: the literal parts verbatim, every `${}` escaped unless it is `SafeHtml`. */
export function html(strings: TemplateStringsArray, ...values: Child[]): SafeHtml {
  let out = strings[0] ?? "";
  for (let i = 0; i < values.length; i++) out += render(values[i] as Child) + (strings[i + 1] ?? "");
  return new SafeHtml(out);
}

/**
 * Opt out of escaping for markup that is already safe: GitHub-rendered Markdown, the SVG icon
 * constants, the stylesheet, JSON made script-safe. Never pass a string that holds user text.
 */
export const raw = (markup: string): SafeHtml => new SafeHtml(markup);
