// The only module that talks to GitHub. Read-only, through the machine's `gh` login
// (ADR 0002: no writes, no webhooks, everything bound to 127.0.0.1).

export interface GhStats {
  calls: number;
  ms: number;
  cacheHits: number;
}

export const stats: GhStats = { calls: 0, ms: 0, cacheHits: 0 };

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

/** Memoise a GitHub read in memory. Concurrent callers share one request. */
export function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    stats.cacheHits++;
    return hit.value as Promise<T>;
  }
  const value = load();
  cache.set(key, { at: Date.now(), value });
  value.catch(() => cache.delete(key));
  return value;
}

async function gh(args: string[], stdin?: string): Promise<string> {
  const started = performance.now();
  stats.calls++;
  const proc = Bun.spawn(["gh", ...args], {
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  stats.ms += performance.now() - started;
  if (code !== 0) throw new Error(`gh ${args.join(" ")} failed (${code}): ${err.slice(0, 600) || out.slice(0, 600)}`);
  return out;
}

/** One GraphQL request, through `gh api graphql --input -`. */
export async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const raw = await gh(["api", "graphql", "--input", "-"], JSON.stringify({ query, variables }));
  const parsed = JSON.parse(raw) as { data?: T; errors?: Array<{ message: string }> };
  if (parsed.errors?.length) throw new Error(`GraphQL: ${parsed.errors.map((e) => e.message).join("; ")}`);
  if (!parsed.data) throw new Error("GraphQL: no data");
  return parsed.data;
}

/** One REST request, for the diff of a pull request. */
export async function rest<T>(path: string): Promise<T> {
  return JSON.parse(await gh(["api", "--paginate", path])) as T;
}

/**
 * Render Markdown exactly as GitHub renders it, in the context of one Repository, so
 * `#12` and `owner/repo#12` resolve the way they do on github.com.
 */
export async function ghMarkdown(text: string, context: string): Promise<string> {
  return gh(["api", "--method", "POST", "markdown", "--input", "-"], JSON.stringify({ text, mode: "gfm", context }));
}

/** The owner of this machine's `gh` login; In-flight PRs are the ones they authored. */
export async function viewerLogin(): Promise<string> {
  return cached("viewer", async () => (JSON.parse(await gh(["api", "user"])) as { login: string }).login);
}
