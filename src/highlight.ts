// Code colours, for both front ends: a Diff's code lines and a Markdown body's fenced blocks. One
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
  /** `#rrggbb` as `github-light` draws it. */
  readonly light: string;
  /** `#rrggbb` as `github-dark` draws it. */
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

/** The language each extension names, lowercased: what a path's extension is looked up in. */
const EXTENSIONS: Readonly<Record<string, Language>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "jsonc",
  json5: "jsonc",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  css: "css",
  scss: "scss",
  sass: "scss",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  rb: "ruby",
  php: "php",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  cs: "csharp",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  sql: "sql",
  diff: "diff",
  patch: "diff",
  dockerfile: "docker",
  mk: "make",
  lua: "lua",
  hcl: "hcl",
  tf: "hcl",
  graphql: "graphql",
  gql: "graphql",
};

/** The two schemes a token carries, by the theme that colours each: `codeToTokensWithThemes` keys
 * the colours it hands back by these, so `variants.light` is the light scheme's. */
const THEME = { light: "github-light", dark: "github-dark" } as const;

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
  return EXTENSIONS[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** The language a fence's info string names, in either spelling: Shiki's own (`typescript`,
 * `shellscript`), or the extension a writer is likelier to type (`ts`, `sh`). Null for a name
 * nothing here highlights, which its owner draws plain. */
export function languageNamed(name: string): Language | null {
  const key = name.trim().toLowerCase();
  if (Object.hasOwn(LANGUAGES, key)) return key as Language;
  return EXTENSIONS[key] ?? null;
}

/** The highlighter, once it is built; null until the first block asks for tokens. */
let highlighter: HighlighterCore | null = null;

/** The one build under way, so two files on the same frame ask Shiki once. */
let building: Promise<void> | null = null;

/** The languages asked for and not loaded yet, in the order they were asked for. */
const wanted = new Set<Language>();

/** The languages loaded into the highlighter, and whether it could not be built at all. */
const loaded = new Set<Language>();
let failed = false;

/** How many highlighters this module has built, one at most: what a test counts to tell a module
 * that loads Shiki on the first block from one that loads it on import. */
let builds = 0;

/** The highlighters built so far, which `highlight.test.ts` reads to tell an import that costs
 * nothing from one that reaches Shiki: a clock would only say how fast the machine is. */
export const highlighterBuilds = (): number => builds;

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
  if (failed || building === null) return false;
  waiting.push(listener);
  return true;
}

/** Tells the waiting draws that the tokens are there, or that they never will be. */
function settle(ready: boolean): void {
  const told = waiting;
  waiting = [];
  if (ready) for (const listener of told) listener();
}

/**
 * `build`'s result, made again once the highlighter has the languages `build` asked for: a page the
 * server renders is served with its code coloured, rather than plain and never upgraded. The TUI
 * cannot wait for one, so a frame asks to be told instead (`whenHighlighted`).
 *
 * A build that could not be made at all leaves `building` null (`drain` swallows it), so the page is
 * served plain instead of never being served.
 */
export async function coloured<T>(build: () => T): Promise<T> {
  let drawn = build();
  while (building !== null) {
    await building;
    drawn = build();
  }
  return drawn;
}

/** Remembers `tokens` under `key`, dropping the oldest block once the cache is full: the newest is
 * what the frame being drawn asked for. */
function keep(key: string, tokens: Highlighted): void {
  cache.set(key, tokens);
  const oldest = cache.keys().next();
  if (cache.size > KEEP && !oldest.done) cache.delete(oldest.value);
}

/** Builds the highlighter with both themes and no language, then loads `language` into it: what the
 * first block of a language needs. */
async function prepare(language: Language): Promise<void> {
  if (highlighter === null) {
    const [{ createHighlighterCore }, { createOnigurumaEngine }] = await Promise.all([
      import("shiki/core"),
      import("shiki/engine/oniguruma"),
    ]);
    builds++;
    highlighter = await createHighlighterCore({
      engine: createOnigurumaEngine(import("shiki/wasm")),
      themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")],
      langs: [],
    });
  }
  if (loaded.has(language)) return;
  await highlighter.loadLanguage(LANGUAGES[language]());
  loaded.add(language);
}

/** Starts building the highlighter, or loading `language` into it, unless that is already under
 * way: the frame that asked draws plainly and is redrawn when the answer lands. A language asked
 * for while another loads waits its turn, so two files of different languages on one frame are both
 * ready by the time the frame is drawn again. */
function ask(language: Language): void {
  if (failed) return;
  if (highlighter !== null && loaded.has(language)) return;
  wanted.add(language);
  if (building === null) building = drain();
}

/** Loads what was asked for, one language at a time, then tells the draws that asked. */
async function drain(): Promise<void> {
  try {
    while (wanted.size > 0) {
      const next = wanted.values().next().value as Language;
      wanted.delete(next);
      await prepare(next);
    }
  } catch {
    failed = true;
    building = null;
    settle(false);
    return;
  }
  // A listener that asks for another language starts a chain of its own, so this one is over first.
  building = null;
  settle(true);
}

/** `text` as tokens, read on from `state` when the block comes in pieces: the state the lines after
 * it start from, or — when Shiki cannot read the text — the state it was given, with no tokens. */
function tokenise(at: HighlighterCore, language: Language, text: string, state: GrammarState | null): Chunk {
  const options = { lang: language, themes: THEME, ...(state === null ? {} : { grammarState: state }) };
  let lines: ThemedTokenWithVariants[][];
  try {
    lines = at.codeToTokensWithThemes(text, options);
  } catch {
    // Shiki cannot read this text: leave it as it was, and let the block read on after it.
    return { tokens: [], state };
  }
  // A token no rule gave a colour takes its theme's own: the page's text colour.
  const plain = { light: at.getTheme(THEME.light).fg ?? "", dark: at.getTheme(THEME.dark).fg ?? "" };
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
 * Null while the highlighter is loading, and for a language nothing here highlights. */
function block(language: Language | null, key: string, text: string): Highlighted | null {
  if (language === null || failed) return null;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const at = highlighter;
  if (at === null || !loaded.has(language)) {
    ask(language);
    return null;
  }
  const chunk = tokenise(at, language, text, null);
  keep(key, chunk.tokens);
  return chunk.tokens;
}

/**
 * `text` — one hunk's old lines or its new ones — highlighted as one block of `path`'s language, one
 * array of tokens per line. Null while the highlighter is still loading, and null for a path nothing
 * here highlights: either way the caller draws what it draws today.
 */
export function highlight(path: string, side: Side, text: string): Highlighted | null {
  return block(languageOf(path), `${path}\u0000${side}\u0000${text}`, text);
}

/** `text` — a fenced code block — highlighted as one block of the language its fence named, one
 * array of tokens per line. Null while the highlighter is still loading, and for a language nothing
 * here highlights. */
export function highlightNamed(name: string, text: string): Highlighted | null {
  return block(languageNamed(name), `\u0000${name}\u0000${text}`, text);
}

/**
 * `text` — one piece of a hunk's old or new lines — highlighted from `state`, the grammar state the
 * lines above it left, and the state the lines after it start from. A hunk larger than one frame
 * may spend is read this way, a piece per frame, so its block keeps the grammar the lines above gave
 * it without the frame waiting for all of them. Null while the highlighter is loading, and for a
 * path nothing here highlights: the caller draws what it drew before.
 */
export function highlightChunk(path: string, text: string, state: GrammarState | null): Chunk | null {
  const language = languageOf(path);
  if (language === null || failed) return null;
  const at = highlighter;
  if (at === null || !loaded.has(language)) {
    ask(language);
    return null;
  }
  return tokenise(at, language, text, state);
}
