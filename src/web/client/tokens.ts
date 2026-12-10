// The token palette: the stylesheet a page's code colours live in. The server names a colour pair the
// first time it draws one (`web/code.ts`), and the head carries the pairs the page was drawn with. A
// part that arrives after the page — a streamed section, a swapped Agent Panel — may draw a pair the
// head has never heard of, so every such message carries the palette with it, and this is what puts
// it in the one `<style>` element the page ships.

/** Gives the page the palette the markup arriving now names. */
export function paintTokens(css: string | undefined): void {
  if (css === undefined) return;
  const style = document.getElementById("token-styles");
  if (style) style.textContent = css;
}
