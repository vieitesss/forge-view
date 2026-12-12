// Code colours: a Diff's code lines and a Markdown body's fenced blocks. One
// Shiki highlighter is built the first time something asks for tokens, never at startup: Shiki is
// reached through `import()`, so a run that draws no code pays nothing for it, and a language is
// loaded when it is first on screen, so a TypeScript Diff never pays for Rust. A path whose
// extension nothing here knows has no tokens, and its owner draws it plain, as it always has.
//
// A block, not a line, is what gets highlighted: a hunk that starts inside a comment or a string
// only colours the rest right when it is tokenised with the lines above it.

import type { GrammarState, HighlighterCore, ThemedTokenWithVariants } from "shiki/core";

/** One token of a highlighted block: the characters, and the colour each scheme gives them. */
export interface Token {
  readonly text: string;
  /** `#rrggbb` as `github-light-default` draws it. */
  readonly light: string;
  /** `#rrggbb` as `github-dark-default` draws it. */
  readonly dark: string;
}

/** A highlighted block, one array of tokens per line of the text it came from. */
export type Highlighted = readonly (readonly Token[])[];

/** Part of a block, and the grammar state the lines after it start from: a hunk too large to
 * tokenise in one frame is read a piece at a time, and each piece picks up where the last ended. */
export interface Chunk {
  readonly tokens: Highlighted;
  /** What to hand the next piece of the same block, or null when the grammar cannot say. */
  readonly state: GrammarState | null;
}

/** Which file a block of a patch is: the old file's lines, or the new one's. */
export type Side = "old" | "new";

/**
 * The languages this module highlights, by the name Shiki gives each, and each a module of its own
 * so only the languages on screen are ever parsed. `languageOf` maps a path to one of these.
 */
const LANGUAGES = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  make: () => import("shiki/langs/make.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  hcl: () => import("shiki/langs/hcl.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
} as const;

type Language = keyof typeof LANGUAGES;

/** The language each extension names, lowercased: what a path's extension is looked up in. A Map,
 * not an object literal, so a name that is an Object.prototype key (`constructor`, `__proto__`) is
 * an extension nothing here knows, not a function this module would hand to the loader. */
const EXTENSIONS = new Map<string, Language>([
  ["ts", "typescript"],
  ["mts", "typescript"],
  ["cts", "typescript"],
  ["tsx", "tsx"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "jsx"],
  ["json", "json"],
  ["jsonc", "jsonc"],
  ["json5", "jsonc"],
  ["yml", "yaml"],
  ["yaml", "yaml"],
  ["toml", "toml"],
  ["md", "markdown"],
  ["markdown", "markdown"],
  ["mdx", "markdown"],
  ["css", "css"],
  ["scss", "scss"],
  ["sass", "scss"],
  ["html", "html"],
  ["htm", "html"],
  ["xml", "xml"],
  ["svg", "xml"],
  ["py", "python"],
  ["rs", "rust"],
  ["go", "go"],
  ["java", "java"],
  ["kt", "kotlin"],
  ["kts", "kotlin"],
  ["swift", "swift"],
  ["rb", "ruby"],
  ["php", "php"],
  ["c", "c"],
  ["h", "c"],
  ["cc", "cpp"],
  ["cpp", "cpp"],
  ["cxx", "cpp"],
  ["hpp", "cpp"],
  ["hxx", "cpp"],
  ["cs", "csharp"],
  ["sh", "shellscript"],
  ["bash", "shellscript"],
  ["zsh", "shellscript"],
  ["sql", "sql"],
  ["diff", "diff"],
  ["patch", "diff"],
  ["dockerfile", "docker"],
  ["mk", "make"],
  ["lua", "lua"],
  ["hcl", "hcl"],
  ["tf", "hcl"],
  ["graphql", "graphql"],
  ["gql", "graphql"],
]);

/** The names a fence gives its language in full, which no extension spells: a body writes
 * ```typescript or ```go, and the extensions above are what a word that is not here is looked up in,
 * so a fence's `ts` or `go` names the same language its extension does. A Map for the reason
 * `EXTENSIONS` is one: a fence word that is an `Object.prototype` key (`constructor`, `__proto__`)
 * names no language, rather than handing the loader a function off the prototype. */
const FENCES = new Map<string, Language>([
  ["typescript", "typescript"],
  ["javascript", "javascript"],
  ["python", "python"],
  ["rust", "rust"],
  ["ruby", "ruby"],
  ["golang", "go"],
  ["kotlin", "kotlin"],
  ["csharp", "csharp"],
  ["shell", "shellscript"],
  ["shellscript", "shellscript"],
  ["docker", "docker"],
  ["make", "make"],
  ["makefile", "make"],
  ["terraform", "hcl"],
]);

/** The two schemes a token carries, by the theme that colours each: `codeToTokensWithThemes` keys
 * the colours it hands back by these, so `variants.light` is the light scheme's. The `-default`
 * pair is the one GitHub draws with today: the legacy themes' comment grey reads 3.24:1 on a diff
 * row's added band, and its orange 3.30:1, under the 4.5:1 code text needs. */
const THEME = { light: "github-light-default", dark: "github-dark-default" } as const;

/** How many blocks one cache keeps, as the Markdown cache keeps its bodies: a Diff of a large PR
 * asks for every hunk of every file it has shown, and the frames after it ask for them again. It is
 * bounded all the same, so a run cannot grow it without end. */
const KEEP = 256;

/** The path's language, from its extension: null for a path nothing here highlights, and for a
 * name with no extension at all (`.gitignore`, `Makefile`), which has no language to look up. */
export function languageOf(path: string): Language | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return EXTENSIONS.get(name.slice(dot + 1).toLowerCase()) ?? null;
}

/** The word a fence's info string names its language by, lowercased: ```ts title=x names `ts`. */
function fenceWord(info: string): string {
  return (info.trim().split(/\s+/)[0] ?? "").toLowerCase();
}

/**
 * A fence's language, from the info string after its ticks: the word is one a fence writes in full
 * (```typescript, ```go) or an extension (```ts, ```yml). Null for a fence that names no language,
 * and for one that names something nothing here highlights (```text, ```console).
 */
export function fenceLanguage(info: string): Language | null {
  const word = fenceWord(info);
  return FENCES.get(word) ?? EXTENSIONS.get(word) ?? null;
}

/** The highlighter, once it is built; null until the first block asks for tokens. */
let highlighter: HighlighterCore | null = null;

/** The one build under way, so two files on the same frame ask Shiki once. */
let building: Promise<void> | null = null;

/** The languages asked for and not loaded yet, in the order they were asked for. */
const wanted = new Set<Language>();

/** The languages loaded into the highlighter, and the ones whose grammar would not load. A grammar
 * that fails costs its own language its colours, never the languages around it. */
const loaded = new Set<Language>();
const broken = new Set<Language>();

/** Whether the highlighter itself could not be built: the one failure that leaves no block coloured. */
let unusable = false;

/** What a language reads once it is loaded: its first block pays for the grammar's own compile and
 * the engine's start — a hundred milliseconds or more, whatever the block's size — so a line is read
 * here, while no frame waits on it. */
const WARM = [
  'a = compute(1, "s") + other.call(b, c); // note',
  "export function f(x) { return x; }",
  "if (!a) { b += 2; }",
].join("\n");

/** How many highlighters this module has built, one at most: what a test counts to tell a module
 * that loads Shiki on the first block from one that loads it on import. */
let builds = 0;

/** The highlighters built so far, which `highlight.test.ts` reads to tell an import that costs
 * nothing from one that reaches Shiki: a clock would only say how fast the machine is. */
export const highlighterBuilds = (): number => builds;

/**
 * The colour both themes give text no rule coloured: what a code block's own text is drawn in. Kept
 * once read, because every run of every block asks
 * for it. Null until the highlighter is built, and for good if it could not be.
 */
let plainInk: { light: string; dark: string } | null = null;

/** Both themes' colours for uncoloured code text, or null while there is no highlighter to say. */
function plainColours(): { light: string; dark: string } | null {
  const at = highlighter;
  if (plainInk !== null || at === null) return plainInk;
  plainInk = { light: at.getTheme(THEME.light).fg ?? "", dark: at.getTheme(THEME.dark).fg ?? "" };
  return plainInk;
}

/** The block cache, by the text it was made from and the path it belongs to. */
const cache = new Map<string, Highlighted>();

/** What to call once the tokens are there: a draw cannot wait for them, so it asks to be drawn
 * again, and these are the frames waiting. */
let waiting: (() => void)[] = [];

/**
 * Asks to be told when the highlighter next has something new: a listener runs once, on the frame
 * after the build or the language it was waiting for lands. False when nothing is under way — the
 * highlighter is ready, or it could not be built — so a caller registers nothing and keeps drawing
 * what it drew before.
 */
export function whenHighlighted(listener: () => void): boolean {
  if (unusable || building === null) return false;
  waiting.push(listener);
  return true;
}

/** Tells the waiting draws that the tokens are there, or that they never will be. */
function settle(ready: boolean): void {
  const told = waiting;
  waiting = [];
  if (ready) for (const listener of told) listener();
}

/** Remembers `tokens` under `key`, dropping the oldest block once the cache is full: the newest is
 * what the frame being drawn asked for. */
function keep(key: string, tokens: Highlighted): void {
  cache.set(key, tokens);
  const oldest = cache.keys().next();
  if (cache.size > KEEP && !oldest.done) cache.delete(oldest.value);
}

/** Builds the highlighter with both themes and no language: what the first block of any language
 * needs before its grammar can be loaded into it. */
async function build(): Promise<HighlighterCore> {
  const [{ createHighlighterCore }, { createOnigurumaEngine }] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/oniguruma"),
  ]);
  builds++;
  return createHighlighterCore({
    engine: createOnigurumaEngine(import("shiki/wasm")),
    themes: [
      import("shiki/themes/github-light-default.mjs"),
      import("shiki/themes/github-dark-default.mjs"),
    ],
    langs: [],
  });
}

/** Starts building the highlighter, or loading `language` into it, unless that is already under
 * way: the frame that asked draws plainly and is redrawn when the answer lands. A language asked
 * for while another loads waits its turn, so two files of different languages on one frame are both
 * ready by the time the frame is drawn again. */
function ask(language: Language): void {
  if (unusable || broken.has(language) || (highlighter !== null && loaded.has(language))) return;
  wanted.add(language);
  if (building === null) building = drain();
}

/** Builds the highlighter if it is not built yet, then loads what was asked for, one language at a
 * time, then tells the draws that asked. A warm start asks for no language and only builds. */
async function drain(): Promise<void> {
  let at: HighlighterCore;
  try {
    highlighter ??= await build();
    at = highlighter;
  } catch {
    unusable = true;
    building = null;
    settle(false);
    return;
  }
  let ready = true;
  while (wanted.size > 0) {
    const next = wanted.values().next().value as Language;
    wanted.delete(next);
    if (broken.has(next) || loaded.has(next)) continue;
    try {
      await at.loadLanguage(LANGUAGES[next]());
      loaded.add(next);
      // The grammar's own compile and the engine's start are paid here, where no frame waits.
      tokenise(at, next, WARM, null);
    } catch {
      // A grammar that will not load costs its own language its colours, never the whole run's.
      broken.add(next);
    }
  }
  // A listener that asks for another language starts a chain of its own, so this one is over first.
  building = null;
  settle(ready);
}

/** A line of more than this many characters is drawn in the code's own colour, with no tokens read
 * for it. What one line costs is its length, and the only thread there is draws every frame and
 * answers every request: a 200 kB line of minified JS read for its colours holds it for twenty
 * seconds, and a megabyte for minutes. GitHub stops highlighting long lines for the same reason, and
 * no line this long is read for its colours anyway. */
const LINE_LIMIT = 1000;

/** A line read while the grammar sits deeper than this many levels is drawn in the code's own colour,
 * and so is every line below it. Its length is not all a line costs: the state it is read from is
 * walked as it is read, so a line costs more the deeper the block sits, and a block that opens a
 * level with every line — generics nested across short lines, none of them long enough for
 * `LINE_LIMIT` — costs the square of its size: 16 000 lines of `Array<` and `>` took four seconds,
 * and a hunk of a generated file takes minutes. Up to some hundreds of levels a line costs what a
 * line costs; a block past this one is not code anyone writes, and what it is read at is the depth it
 * reached when the reading stopped. */
const DEPTH_LIMIT = 512;

/** How many lines are read before the depth the grammar has reached is weighed again: a piece stays
 * small enough that the one read past the limit still costs a frame its own time. */
const DEPTH_PIECE = 64;

/** How deep the grammar sits in `state`: what a line read from it costs more than a line read from the
 * start of the grammar. Zero for a block read from the start, as every block starts. */
function depthOf(state: GrammarState | null): number {
  return state?.getInternalStack()?.depth ?? 0;
}

/** `text` as tokens, read on from `state` when the block comes in pieces: the state the lines after
 * it start from, or — when Shiki cannot read the text — no tokens and no state. A line past
 * `LINE_LIMIT` is one thing not read: it keeps the state the lines above it left, and the lines below
 * it read on from there. A block nested past `DEPTH_LIMIT` is the other: it is read as far as that, and
 * the lines below it keep no tokens, so the draw gives them the code's own colour. */
function tokenise(at: HighlighterCore, language: Language, text: string, state: GrammarState | null): Chunk {
  const rows = text.split("\n");
  const tokens: (readonly Token[])[] = rows.map(() => []);
  // The runs of lines between the long ones are read as the block would have been read in one go, one
  // run picking up the state the run above it left: the long line between them keeps that state for
  // the run below it, so what follows a line nobody read is still read in the grammar the block is in.
  // Each run is read a piece at a time, because the depth the block has reached is what decides how
  // much the lines after it cost, and only the grammar says what that depth is.
  let carried = state;
  let from = 0;
  for (let end = 0; end <= rows.length; end++) {
    if (end < rows.length && rows[end]!.length <= LINE_LIMIT) continue;
    while (from < end && depthOf(carried) <= DEPTH_LIMIT) {
      const to = Math.min(from + DEPTH_PIECE, end);
      const run = readRun(at, language, rows.slice(from, to).join("\n"), carried);
      // Nothing read at all: the piece is plain, and the lines after it are read from the grammar's
      // start rather than from a state that no longer describes them.
      if (run.tokens.length === 0) return { tokens: [], state: null };
      run.tokens.forEach((line, index) => (tokens[from + index] = line));
      carried = run.state;
      from = to;
    }
    from = end + 1;
  }
  return { tokens, state: carried };
}

/** `text` as tokens, read from `state`: the state the lines after it start from, or — when Shiki cannot
 * read the text — no tokens and no state, so the piece after it is read from the start of the grammar
 * rather than from a state that no longer describes the lines below it. */
function readRun(at: HighlighterCore, language: Language, text: string, state: GrammarState | null): Chunk {
  // No clock in the reading: Shiki's own is half a second a line, and a machine busy enough to run out
  // of it is handed the rest of that line as one token without a colour, so a row would be drawn
  // plainly for asking how loaded the machine was. What a line costs is its length, not the time the
  // machine happens to have.
  const options = { lang: language, themes: THEME, tokenizeTimeLimit: 0, ...(state === null ? {} : { grammarState: state }) };
  let lines: ThemedTokenWithVariants[][];
  try {
    lines = at.codeToTokensWithThemes(text, options);
  } catch {
    // Shiki cannot read this text: no tokens, and no state to carry — one reading that fails must not
    // decide how every line below it is read.
    return { tokens: [], state: null };
  }
  // A token no rule gave a colour takes its theme's own: the page's text colour.
  const plain = plainColours() ?? { light: "", dark: "" };
  const tokens = lines.map((line) =>
    line.map((token) => ({
      text: token.content,
      light: token.variants.light?.color ?? plain.light,
      dark: token.variants.dark?.color ?? plain.dark,
    })),
  );
  const after = at.getLastGrammarState(lines) ?? null;
  return { tokens, state: after };
}

/** A block of `language`, cached under `key`: the one place a whole block is tokenised and kept.
 * Null while the highlighter is loading, and for a language nothing here highlights, or one whose
 * grammar would not load. */
function block(language: Language | null, key: string, text: string): Highlighted | null {
  if (language === null || unusable || broken.has(language)) return null;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const at = highlighter;
  if (at === null || !loaded.has(language)) {
    ask(language);
    return null;
  }
  const block = tokenise(at, language, text, null).tokens;
  keep(key, block);
  return block;
}

/**
 * `text` — one hunk's old lines or its new ones — highlighted as one block of `path`'s language, one
 * array of tokens per line. Null while the highlighter is still loading, and null for a path nothing
 * here highlights: either way the caller draws what it draws today.
 */
export function highlight(path: string, side: Side, text: string): Highlighted | null {
  return block(languageOf(path), `${path}\u0000${side}\u0000${text}`, text);
}

/**
 * `text` — a Markdown body's fenced block, its lines between the fences — highlighted as the language
 * the fence's `info` names, one array of tokens per line. Null as `highlight` is: while the
 * highlighter loads, and for a fence whose language nothing here highlights.
 */
export function highlightFence(info: string, text: string): Highlighted | null {
  return block(fenceLanguage(info), `\u0000fence\u0000${info}\u0000${text}`, text);
}

/**
 * `text` — one piece of a hunk's old or new lines — highlighted from `state`, the grammar state the
 * lines above it left, and the state the lines after it start from. A hunk larger than one frame
 * may spend is read this way, a piece per frame, so its block keeps the grammar the lines above gave
 * it without the frame waiting for all of them. Null while the highlighter is loading, and for a
 * path nothing here highlights: the caller draws what it drew before.
 */
export function highlightChunk(path: string, text: string, state: GrammarState | null): Chunk | null {
  return chunkIn(languageOf(path), text, state);
}

/**
 * `text` — one piece of a Markdown body's fenced block — highlighted as the language the fence's
 * `info` names, from `state`, and the state the lines after it start from. A block larger than one
 * frame may spend is read this way, as a hunk of a patch is. Null as `highlightChunk` is.
 */
export function highlightFenceChunk(info: string, text: string, state: GrammarState | null): Chunk | null {
  return chunkIn(fenceLanguage(info), text, state);
}

/** `text` in `language` read on from `state`: the piece's tokens and the state the lines after it
 * start from, or null while the highlighter is still loading, for a language nothing here reads, and
 * for one whose grammar would not load. */
function chunkIn(language: Language | null, text: string, state: GrammarState | null): Chunk | null {
  if (language === null || unusable || broken.has(language)) return null;
  const at = highlighter;
  if (at === null || !loaded.has(language)) {
    ask(language);
    return null;
  }
  return tokenise(at, language, text, state);
}
